"use server";

import { revalidatePath } from "next/cache";
import { requireSession, isAdminOrAbove } from "@/lib/session";
import {
  getProductionPlanWeek,
  getProductionPlanEligibleEmployees,
  type ProductionPlanWeek,
  type ProductionPlanRow,
} from "@/lib/data";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { sendHtmlEmail } from "@/lib/mailer";
import { categoryDisplayLabel, PRODUCTION_PLAN_WEEKLY_CAPACITY } from "@/lib/constants";
import { format, parseISO } from "date-fns";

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
    const eligible = await getProductionPlanEligibleEmployees();
    const week = await getProductionPlanWeek(weekStart, eligible.map((u) => u.id));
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

export type ProductionPlanRowTarget = { projectId: string; category?: undefined } | { projectId?: undefined; category: string };

/**
 * Abeer, 2026-11-30: "make all the fields editable... admin can edit the
 * existing hours of an employee... should not reflect back to the
 * respective users" — Edit mode lets an Admin/Super Admin type a number
 * for ANY row (a project OR one of the 4 freely-editable categories:
 * Training/Research, Overhead, PTO, PTO BANKING), even one that already
 * has the employee's own live hours — this always wins for display in
 * getProductionPlanWeek. Writes only to this overlay table, never to
 * timesheet_entries, so the employee's own Timesheet grid never changes.
 */
export async function updateProductionPlanOverlayAction(
  weekStart: string,
  target: ProductionPlanRowTarget,
  employeeId: string,
  hours: number
): Promise<{ success: boolean; error?: string }> {
  const session = await requireAdminOrAbove();
  if (!Number.isFinite(hours) || hours < 0) {
    return { success: false, error: "Enter a valid, non-negative number of hours." };
  }

  let query = supabaseAdmin
    .from("production_plan_manual_hours")
    .select("id")
    .eq("week_start", weekStart)
    .eq("employee_id", employeeId);
  query = target.projectId ? query.eq("project_id", target.projectId) : query.eq("category", target.category as string);
  const { data: existing } = await query.maybeSingle();

  if (existing) {
    const { error } = await supabaseAdmin
      .from("production_plan_manual_hours")
      .update({ hours, updated_by: session.userId, updated_at: new Date().toISOString() })
      .eq("id", existing.id);
    if (error) return { success: false, error: error.message };
  } else {
    const { error } = await supabaseAdmin.from("production_plan_manual_hours").insert({
      week_start: weekStart,
      project_id: target.projectId ?? null,
      category: target.category ?? null,
      employee_id: employeeId,
      hours,
      updated_by: session.userId,
    });
    if (error) {
      if (error.code === "PGRST205") {
        return { success: false, error: "This needs supabase_patch_32_production_plan_overlay_and_eta.sql run first." };
      }
      return { success: false, error: error.message };
    }
  }

  revalidatePath("/production_planning");
  return { success: true };
}

/**
 * Abeer, 2026-11-30: per-week, per-project ETA — a fresh date for this
 * project in THIS week's plan only, not a permanent property of the
 * project (confirmed with the user). `null` clears it.
 */
export async function updateProductionPlanProjectEtaAction(
  weekStart: string,
  projectId: string,
  etaDate: string | null
): Promise<{ success: boolean; error?: string }> {
  const session = await requireAdminOrAbove();

  const { error } = await supabaseAdmin.from("production_plan_project_eta").upsert(
    {
      week_start: weekStart,
      project_id: projectId,
      eta_date: etaDate,
      updated_by: session.userId,
      updated_at: new Date().toISOString(),
    },
    { onConflict: "week_start,project_id" }
  );
  if (error) {
    if (error.code === "PGRST205") {
      return { success: false, error: "This needs supabase_patch_32_production_plan_overlay_and_eta.sql run first." };
    }
    return { success: false, error: error.message };
  }

  revalidatePath("/production_planning");
  return { success: true };
}

function rowLabelForEmail(r: ProductionPlanRow): string {
  if (r.project) {
    const tag = [r.project.eco_matrix_number, r.project.client_project_number].filter(Boolean).join(" | ");
    return `${tag ? `${tag} | ` : ""}${r.project.name}`;
  }
  return r.label ? categoryDisplayLabel(r.label) : "Row";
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
  const employees = await getProductionPlanEligibleEmployees();
  const week = await getProductionPlanWeek(weekStart, employees.map((u) => u.id));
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
  // Abeer, 2026-11-30: "add one project ETA at the very first column
  // just after the project's name... make sure the complete format
  // would be sent across the emails as well" — ETA column right after
  // the row label, same position as the on-screen grid.
  const headerCells = employeeIds
    .map((id) => `<th style="padding:4px 8px;border:1px solid #ddd;">${nameById.get(id) ?? "?"}</th>`)
    .join("");
  const bodyRows = week.rows
    .map((r) => {
      const cells = employeeIds
        .map((id) => `<td style="padding:4px 8px;border:1px solid #ddd;text-align:center;">${r.entries[id] ? r.entries[id] : ""}</td>`)
        .join("");
      const rowTotalHours = Object.values(r.entries).reduce((s, v) => s + (v || 0), 0);
      const etaCell = r.eta ? format(parseISO(r.eta), "LLL d, yyyy") : "";
      return `<tr><td style="padding:4px 8px;border:1px solid #ddd;">${rowLabelForEmail(r)}</td><td style="padding:4px 8px;border:1px solid #ddd;text-align:center;">${etaCell}</td>${cells}<td style="padding:4px 8px;border:1px solid #ddd;text-align:center;font-weight:bold;">${rowTotalHours || ""}</td></tr>`;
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
      <thead><tr><th style="padding:4px 8px;border:1px solid #ddd;">Projects Tag</th><th style="padding:4px 8px;border:1px solid #ddd;">ETA</th>${headerCells}<th style="padding:4px 8px;border:1px solid #ddd;">Total</th></tr></thead>
      <tbody>
        ${bodyRows}
        <tr style="font-weight:bold;background:#fef3c7;"><td style="padding:4px 8px;border:1px solid #ddd;">Total</td><td style="padding:4px 8px;border:1px solid #ddd;"></td>${totalCells}<td style="padding:4px 8px;border:1px solid #ddd;"></td></tr>
        <tr style="font-weight:bold;background:#f3f4f6;"><td style="padding:4px 8px;border:1px solid #ddd;">Availability</td><td style="padding:4px 8px;border:1px solid #ddd;"></td>${availabilityCells}<td style="padding:4px 8px;border:1px solid #ddd;"></td></tr>
      </tbody>
    </table>
  `;

  // Abeer, 2026-11-30: "every employee, everyone in the tool must
  // receive the email" — replaces the 2 hardcoded dev addresses.
  // Confirmed with the user: same set as the grid (Consultants/
  // Accountants excluded from both).
  const recipients = employees.map((u) => u.email).filter((e): e is string => !!e);

  const result = await sendHtmlEmail(
    recipients,
    `Production Plan finalized — ${weekStart} to ${week.weekEnd}`,
    html,
    `Production plan finalized for the week of ${weekStart} to ${week.weekEnd} by ${session.name}.`
  );
  if (!result.sent) return { success: false, error: result.reason ?? "Could not send the email." };
  return { success: true };
}
