"use server";

import { revalidatePath } from "next/cache";
import { requireSession, isAdminOrAbove } from "@/lib/session";
import { getProductionPlanWeek, getAllUsers, type ProductionPlanWeek, type ProductionPlanRow } from "@/lib/data";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { sendHtmlEmail } from "@/lib/mailer";
import { PRODUCTION_PLAN_WEEKLY_CAPACITY } from "@/lib/constants";

// Abeer, 2026-11-29: "no editing email give a button there finalise
// planing... when clicked on then send email of complete snapshot" —
// pin/unpin/hour edits no longer email anything by themselves; the only
// email is the one explicit "Finalize Planning" send below. TEMPORARY
// dev-phase recipient list.
const PRODUCTION_PLAN_EMAIL_RECIPIENTS = ["abeergandhi2@gmail.com", "gandhiabeer2@gmail.com"];

async function requireAdminOrAbove() {
  const session = await requireSession();
  if (!isAdminOrAbove(session)) {
    throw new Error("Only an Admin or Super Admin can edit the production plan.");
  }
  return session;
}

/** Client-callable wrapper — getProductionPlanWeek itself is a plain data.ts read, not a server action. */
export async function getProductionPlanWeekAction(
  weekStart: string
): Promise<{ success: boolean; week?: ProductionPlanWeek; error?: string }> {
  await requireSession();
  try {
    const week = await getProductionPlanWeek(weekStart);
    return { success: true, week };
  } catch (err) {
    const code = (err as { code?: string })?.code;
    if (code === "PGRST205") {
      return { success: false, error: "This needs supabase_patch_30_production_planning.sql run first." };
    }
    return { success: false, error: (err as Error).message };
  }
}

/**
 * Pins a project onto one week's view even before anyone has logged
 * unsubmitted hours against it — getProductionPlanWeek (data.ts) already
 * shows any project/category with live unsubmitted hours automatically;
 * this is only for "I want to see this row even at zero right now."
 */
export async function pinProductionPlanProjectAction(
  weekStart: string,
  projectId: string
): Promise<{ success: boolean; error?: string }> {
  const session = await requireAdminOrAbove();

  const { data: existing } = await supabaseAdmin
    .from("production_plan_pinned_projects")
    .select("id")
    .eq("week_start", weekStart)
    .eq("project_id", projectId)
    .maybeSingle();
  if (existing) return { success: true };

  const { count } = await supabaseAdmin
    .from("production_plan_pinned_projects")
    .select("*", { count: "exact", head: true })
    .eq("week_start", weekStart);

  const { error } = await supabaseAdmin
    .from("production_plan_pinned_projects")
    .insert({ week_start: weekStart, project_id: projectId, sort_order: count ?? 0, created_by: session.userId });
  if (error) {
    if (error.code === "PGRST205") {
      return { success: false, error: "This needs supabase_patch_30_production_planning.sql run first." };
    }
    return { success: false, error: error.message };
  }

  revalidatePath("/production_planning");
  return { success: true };
}

/** Unpins a project from a week's view (only matters when it currently has zero live hours anyway). */
export async function unpinProductionPlanProjectAction(
  weekStart: string,
  projectId: string
): Promise<{ success: boolean; error?: string }> {
  await requireAdminOrAbove();
  const { error } = await supabaseAdmin
    .from("production_plan_pinned_projects")
    .delete()
    .eq("week_start", weekStart)
    .eq("project_id", projectId);
  if (error) return { success: false, error: error.message };
  revalidatePath("/production_planning");
  return { success: true };
}

/**
 * Admin/Super Admin types a planned-hours projection for one employee on
 * one project row — only ever actually shown (see getProductionPlanWeek)
 * when that employee has no LIVE unsubmitted timesheet hours of their
 * own for it yet, so this can never silently override real data.
 */
export async function updateProductionPlanManualHoursAction(
  weekStart: string,
  projectId: string,
  employeeId: string,
  hours: number
): Promise<{ success: boolean; error?: string }> {
  const session = await requireAdminOrAbove();
  if (!Number.isFinite(hours) || hours < 0) {
    return { success: false, error: "Enter a valid, non-negative number of hours." };
  }

  const { data: existing } = await supabaseAdmin
    .from("production_plan_manual_hours")
    .select("id")
    .eq("week_start", weekStart)
    .eq("project_id", projectId)
    .eq("employee_id", employeeId)
    .maybeSingle();

  if (existing) {
    const { error } = await supabaseAdmin
      .from("production_plan_manual_hours")
      .update({ hours, updated_by: session.userId, updated_at: new Date().toISOString() })
      .eq("id", existing.id);
    if (error) return { success: false, error: error.message };
  } else {
    const { error } = await supabaseAdmin.from("production_plan_manual_hours").insert({
      week_start: weekStart,
      project_id: projectId,
      employee_id: employeeId,
      hours,
      updated_by: session.userId,
    });
    if (error) {
      if (error.code === "PGRST205") {
        return { success: false, error: "This needs supabase_patch_31_production_plan_manual_hours.sql run first." };
      }
      return { success: false, error: error.message };
    }
  }

  revalidatePath("/production_planning");
  return { success: true };
}

function rowLabelForEmail(r: ProductionPlanRow): string {
  if (r.project) {
    const tag = [r.project.eco_matrix_number, r.project.client_project_number].filter(Boolean).join(" | ");
    return `${tag ? `${tag} | ` : ""}${r.project.name}`;
  }
  return r.label ?? "Row";
}

/**
 * Abeer, 2026-11-29: "give a button there finalise planing or somthing
 * and when clicked on then send email of complete snapshot of the
 * complete grid along with hours and everything" — the only email this
 * page ever sends; everything else (pinning, unpinning, typing a manual
 * hour) stays silent.
 */
export async function finalizeProductionPlanAction(weekStart: string): Promise<{ success: boolean; error?: string }> {
  const session = await requireAdminOrAbove();
  const week = await getProductionPlanWeek(weekStart);
  const employees = await getAllUsers();
  const nameById = new Map(employees.map((u) => [u.id, u.name]));

  const employeeIdsWithData = [...new Set(week.rows.flatMap((r) => Object.keys(r.entries)))];
  const employeeIds = employees.map((u) => u.id).filter((id) => employeeIdsWithData.includes(id));

  const employeeTotals: Record<string, number> = {};
  for (const id of employeeIds) {
    employeeTotals[id] = week.rows.reduce((sum, r) => sum + (r.entries[id] ?? 0), 0);
  }

  // Abeer, 2026-11-29: "the project total hours is not coming on the
  // email, so just add that" — per-row Total column, matching the
  // on-screen grid's own rightmost column exactly.
  const headerCells = employeeIds
    .map((id) => `<th style="padding:4px 8px;border:1px solid #ddd;">${nameById.get(id) ?? "?"}</th>`)
    .join("");
  const bodyRows = week.rows
    .map((r) => {
      const cells = employeeIds
        .map((id) => `<td style="padding:4px 8px;border:1px solid #ddd;text-align:center;">${r.entries[id] ? r.entries[id] : ""}</td>`)
        .join("");
      const rowTotalHours = Object.values(r.entries).reduce((s, v) => s + (v || 0), 0);
      return `<tr><td style="padding:4px 8px;border:1px solid #ddd;">${rowLabelForEmail(r)}</td>${cells}<td style="padding:4px 8px;border:1px solid #ddd;text-align:center;font-weight:bold;">${rowTotalHours || ""}</td></tr>`;
    })
    .join("");
  const totalCells = employeeIds
    .map((id) => `<td style="padding:4px 8px;border:1px solid #ddd;text-align:center;">${employeeTotals[id] || 0}</td>`)
    .join("");
  const availabilityCells = employeeIds
    .map((id) => {
      const avail = PRODUCTION_PLAN_WEEKLY_CAPACITY - (employeeTotals[id] || 0);
      return `<td style="padding:4px 8px;border:1px solid #ddd;text-align:center;${avail < 0 ? "color:#dc2626;" : ""}">${avail}</td>`;
    })
    .join("");

  const html = `
    <p>Production plan finalized for the week of <strong>${weekStart}</strong> to ${week.weekEnd} by ${session.name}.</p>
    <table style="border-collapse:collapse;font-size:12px;">
      <thead><tr><th style="padding:4px 8px;border:1px solid #ddd;">Projects Tag</th>${headerCells}<th style="padding:4px 8px;border:1px solid #ddd;">Total</th></tr></thead>
      <tbody>
        ${bodyRows}
        <tr style="font-weight:bold;background:#fef3c7;"><td style="padding:4px 8px;border:1px solid #ddd;">Total</td>${totalCells}<td style="padding:4px 8px;border:1px solid #ddd;"></td></tr>
        <tr style="font-weight:bold;background:#f3f4f6;"><td style="padding:4px 8px;border:1px solid #ddd;">Availability</td>${availabilityCells}<td style="padding:4px 8px;border:1px solid #ddd;"></td></tr>
      </tbody>
    </table>
  `;

  const result = await sendHtmlEmail(
    PRODUCTION_PLAN_EMAIL_RECIPIENTS,
    `Production Plan finalized — ${weekStart} to ${week.weekEnd}`,
    html,
    `Production plan finalized for the week of ${weekStart} to ${week.weekEnd} by ${session.name}.`
  );
  if (!result.sent) return { success: false, error: result.reason ?? "Could not send the email." };
  return { success: true };
}
