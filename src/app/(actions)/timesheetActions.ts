"use server";

import { revalidatePath, revalidateTag } from "next/cache";
import { requireSession, requireSuperAdminOnly, isSuperAdminOnly } from "@/lib/session";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { canSubmitDay, isWeekUnlocked, hasCommentMismatch } from "@/lib/timesheetMath";
import { isWeekend, getPrecedingWeekdays } from "@/lib/dateUtils";
import { isProjectSelectableBySession } from "@/lib/projectVisibility";
import {
  SPECIAL_VACATION_BANKING_CATEGORY,
  SYSTEM_MANAGED_CATEGORIES,
  SUPER_ADMIN_WEEK_GATE_EXEMPT_THROUGH,
} from "@/lib/constants";
import type { Project, SessionPayload } from "@/lib/types";

/**
 * Server-side check for the "finish last week before starting a new one"
 * gate — queries only the 5 specific preceding weekdays (which may span
 * into the previous month) rather than assuming they fall in the same
 * month as `dateStr`.
 *
 * Abeer, 2026-12-02: "open the november as well completely and till
 * december this week then it will be normal from them as well" — a Super
 * Admin is exempt through SUPER_ADMIN_WEEK_GATE_EXEMPT_THROUGH (genuinely
 * open/editable, not a fake "already submitted" placeholder); from the
 * following Monday the gate applies to them exactly like anyone else.
 */
async function checkWeekUnlocked(session: SessionPayload, dateStr: string): Promise<boolean> {
  if (isWeekend(dateStr)) return true;
  if (isSuperAdminOnly(session) && dateStr <= SUPER_ADMIN_WEEK_GATE_EXEMPT_THROUGH) return true;
  const priorWeekdays = getPrecedingWeekdays(dateStr);
  const { data: submitted, error } = await supabaseAdmin
    .from("submitted_days")
    .select("entry_date")
    .eq("employee_id", session.userId)
    .in("entry_date", priorWeekdays);
  if (error) throw error;
  return isWeekUnlocked(dateStr, new Set((submitted ?? []).map((s) => s.entry_date)));
}

export interface CellTarget {
  projectId: string | null; // exactly one of projectId/category is set
  category: string | null;
}

export interface UpdateCellResult {
  success: boolean;
  error?: string;
}

/**
 * Mirrors v1's /timesheet/update — upserts a single cell (hours + comment)
 * for the current user on a given date, matching on (employee, date,
 * project_id) or (employee, date, category) depending on which is set.
 */
export async function updateTimesheetCellAction(
  target: CellTarget,
  dateStr: string,
  hours: number,
  comment: string
): Promise<UpdateCellResult> {
  const session = await requireSession();

  if (!target.projectId && !target.category) {
    return { success: false, error: "No project or category specified." };
  }

  // Abeer, 2026-11-29: "users cant add hours themselves there from there
  // grid" — Annual/Earned Leave, Sick Leave, Special Vacation, and
  // Special Vacation Banking are system-managed: the only way a value
  // lands here is an approved leave request's auto-fill
  // (syncTimesheetForApprovedLeave in leaveActions.ts). Enforced here too,
  // not just by disabling the input client-side, since this action can be
  // called directly.
  if (target.category && (SYSTEM_MANAGED_CATEGORIES as readonly string[]).includes(target.category)) {
    return {
      success: false,
      error: `${target.category} is filled automatically when a leave request is approved — submit a leave request instead of entering hours here.`,
    };
  }

  // Check if the day is locked (submitted) before allowing an edit.
  const { data: locked } = await supabaseAdmin
    .from("submitted_days")
    .select("id")
    .eq("employee_id", session.userId)
    .eq("entry_date", dateStr)
    .maybeSingle();
  if (locked) {
    return { success: false, error: "This day is locked and cannot be edited." };
  }

  // Abeer, 2026-12-02: "remove that week lock logic as well" — a
  // Consultant's timesheet is hours + project + submit only.
  if (session.userType !== "consultant" && !(await checkWeekUnlocked(session, dateStr))) {
    return {
      success: false,
      error: "You must fully submit last week (Mon-Fri) before entering hours for this week.",
    };
  }

  const matchColumn = target.projectId ? "project_id" : "category";
  const matchValue = target.projectId ?? target.category;

  const { data: existing } = await supabaseAdmin
    .from("timesheet_entries")
    .select("id")
    .eq("employee_id", session.userId)
    .eq("entry_date", dateStr)
    .eq(matchColumn, matchValue as string)
    .maybeSingle();

  if (existing) {
    const { error } = await supabaseAdmin
      .from("timesheet_entries")
      .update({ hours, comment })
      .eq("id", existing.id);
    if (error) return { success: false, error: error.message };
  } else {
    const { error } = await supabaseAdmin.from("timesheet_entries").insert({
      employee_id: session.userId,
      entry_date: dateStr,
      hours,
      comment,
      project_id: target.projectId,
      category: target.category,
    });
    if (error) return { success: false, error: error.message };
  }

  revalidatePath("/timesheet");
  return { success: true };
}

export interface SubmitDayResult {
  success: boolean;
  error?: string;
}

/**
 * Mirrors v1's /timesheet/submit_day: weekday requires >=7.75 total hours
 * (excluding 'Overtime Logged'); weekend has no minimum. Writes a
 * submitted_days row that locks the day.
 */
export async function submitDayAction(dateStr: string): Promise<SubmitDayResult> {
  const session = await requireSession();

  const { data: already } = await supabaseAdmin
    .from("submitted_days")
    .select("id")
    .eq("employee_id", session.userId)
    .eq("entry_date", dateStr)
    .maybeSingle();
  if (already) {
    return { success: false, error: "Day already submitted" };
  }

  const isConsultant = session.userType === "consultant";

  if (!isConsultant && !(await checkWeekUnlocked(session, dateStr))) {
    return {
      success: false,
      error: "You must fully submit last week (Mon-Fri) before submitting this week.",
    };
  }

  const { data: entries, error: entriesError } = await supabaseAdmin
    .from("timesheet_entries")
    .select("hours, category, project_id, comment")
    .eq("employee_id", session.userId)
    .eq("entry_date", dateStr);
  if (entriesError) return { success: false, error: entriesError.message };

  // Abeer, 2026-11-29: "make sure these all metrics inside the timesheets
  // are properly calculated and no errors in them" — Special Vacation
  // Banking's whole point is a NEGATIVE bookkeeping offset (so a worked
  // holiday/Saturday doesn't also pay out as overtime) for a comp-off
  // day's worth of leave to be used later — it says nothing about whether
  // TODAY's real work happened. Folding it into this sum could cancel out
  // genuine project hours and wrongly block submitting a day that was
  // actually fully worked (e.g. 7.75 project hours + -7.75 banking = 0,
  // under the minimum) — excluded here the same way "Overtime Logged" is.
  const totalExcludingOvertimeLogged = (entries ?? [])
    .filter((e) => e.category !== "Overtime Logged" && e.category !== SPECIAL_VACATION_BANKING_CATEGORY)
    .reduce((sum, e) => sum + Number(e.hours ?? 0), 0);

  // Abeer, 2026-12-02: "fix this for weekends ... only if in special
  // vacation cases" — a locked Special Vacation Banking entry (always
  // stored as a negative value) sets the real floor for the day, on top
  // of the normal weekday 7.75 / weekend no-minimum rule. Its own hours
  // are already excluded above, so pass the banked amount in separately.
  const bankingHours = Math.abs(
    (entries ?? [])
      .filter((e) => e.category === SPECIAL_VACATION_BANKING_CATEGORY)
      .reduce((sum, e) => sum + Number(e.hours ?? 0), 0)
  );

  // Abeer, 2026-12-02: "no 7.75 rule... only they'll put the hours and
  // they will submit it" — a Consultant's day only needs any hours
  // logged at all, no mandatory comment, no comment-breakdown checks
  // (they have no comment UI to create a breakdown with in the first
  // place).
  if (isConsultant) {
    if (totalExcludingOvertimeLogged <= 0) {
      return { success: false, error: "Log at least some hours before submitting." };
    }
  } else {
    const check = canSubmitDay(dateStr, totalExcludingOvertimeLogged, bankingHours);
    if (!check.ok) {
      return { success: false, error: check.reason };
    }

    // New rule (server-side mirror of the client's dayHasCommentMismatch):
    // a project row's hours must still match the sum of its own saved
    // comment breakdown — catches a cell edited directly after a structured
    // comment was already saved for it, which the client hides the Submit
    // button for but a direct action call could otherwise bypass.
    for (const e of entries ?? []) {
      if (!e.project_id) continue;
      if (hasCommentMismatch(Number(e.hours ?? 0), e.comment)) {
        const { data: project } = await supabaseAdmin
          .from("projects")
          .select("name")
          .eq("id", e.project_id)
          .maybeSingle();
        const projectName = project?.name ?? "Unknown Project";
        return {
          success: false,
          error: `'${projectName}''s hours don't match its saved comment breakdown. Open the comment and re-save it, or adjust the hours to match.`,
        };
      }
    }
  }

  // Mirrors v1's second server-side check (weekdays only, exactly like the
  // 7.75 check above): every REAL PROJECT row with hours > 0 must have a
  // non-empty saved comment. A comment of '[]' (an emptied structured
  // breakdown) counts as missing, same as v1. Categories are exempt.
  if (!isConsultant && !isWeekend(dateStr)) {
    // 2026-12-07: "For Super admin projects, dont make comments mandatory
    // to be able to submit" — look up which of this day's project rows are
    // linked to the "Super Admin" project_scopes row so those specific
    // rows are exempt, same as categories already are.
    const projectIds = Array.from(
      new Set((entries ?? []).map((e) => e.project_id).filter((id): id is string => !!id))
    );
    let superAdminProjectIds = new Set<string>();
    if (projectIds.length > 0) {
      const { data: links } = await supabaseAdmin
        .from("project_scope_links")
        .select("project_id, project_scopes(name)")
        .in("project_id", projectIds);
      superAdminProjectIds = new Set(
        (links ?? [])
          .filter((l) => {
            const scope = l.project_scopes as { name: string } | { name: string }[] | null;
            const name = Array.isArray(scope) ? scope[0]?.name : scope?.name;
            return name === "Super Admin";
          })
          .map((l) => l.project_id as string)
      );
    }

    for (const e of entries ?? []) {
      if (!e.project_id) continue; // categories don't require a comment
      if (superAdminProjectIds.has(e.project_id)) continue;
      const hours = Number(e.hours ?? 0);
      if (hours <= 0) continue;
      const comment = (e.comment ?? "").trim();
      if (!comment || comment === "[]") {
        const { data: project } = await supabaseAdmin
          .from("projects")
          .select("name")
          .eq("id", e.project_id)
          .maybeSingle();
        const projectName = project?.name ?? "Unknown Project";
        return {
          success: false,
          error: `A comment is mandatory for project '${projectName}' which has hours logged.`,
        };
      }
    }
  }

  // Abeer, 2026-12-02: same exclusion as canSubmitDay's own check above —
  // Special Vacation Banking is a negative bookkeeping offset, not hours
  // actually worked, so it must not net into the stored total_hours that
  // Reports'/Timesheet's "Monthly Total" card and the Submission Log read
  // back later.
  const totalHours = (entries ?? [])
    .filter((e) => e.category !== SPECIAL_VACATION_BANKING_CATEGORY)
    .reduce((sum, e) => sum + Number(e.hours ?? 0), 0);
  const entriesSnapshot: Record<string, { hours: number; comment: string | null }> = {};
  for (const e of entries ?? []) {
    const key = e.project_id ?? e.category ?? "unknown";
    entriesSnapshot[key] = { hours: Number(e.hours ?? 0), comment: e.comment };
  }

  const { error } = await supabaseAdmin.from("submitted_days").insert({
    employee_id: session.userId,
    entry_date: dateStr,
    total_hours: totalHours,
    entries_data: entriesSnapshot,
  });
  if (error) return { success: false, error: error.message };

  revalidatePath("/timesheet");
  return { success: true };
}

/**
 * Super-Admin-only (Abeer, 2026-11-21: "admin reopen option i dont want
 * that" — moved off plain Admin, matching the page guards on both of this
 * action's callers, /reopen_timesheets and /reports).
 */
export async function reopenDayAction(employeeId: string, dateStr: string) {
  await requireSuperAdminOnly();
  const { error } = await supabaseAdmin
    .from("submitted_days")
    .delete()
    .eq("employee_id", employeeId)
    .eq("entry_date", dateStr);
  if (error) throw error;
  revalidatePath("/reports");
  revalidatePath("/admin/timesheet_view");
  revalidateTag("reopen-timesheets"); // so the just-reopened day drops off this cached list immediately
}

/**
 * Mirrors v1's /timesheet/add_project_row: when an employee picks a
 * project from one of the Timesheet page's two grouped dropdowns (Energy
 * Modelling / BIM and AutoCad), this adds a visible row for that project
 * to the grid by inserting a 0-hour placeholder entry on the first day of
 * the currently-viewed month — the same "add a row on demand" mechanic
 * v1 used, just via a Server Action instead of a raw fetch() to a route.
 * A no-op if the project already has an entry that month (mirrors v1's
 * addedProjects de-dupe check).
 */
export async function addProjectRowAction(projectId: string, firstDateOfMonth: string) {
  const session = await requireSession();

  // v3.0 (supabase_patch_12): re-checked server-side, not just hidden from
  // the picker — a project narrowed to "Intern" only must not be addable
  // by a direct call either. Missing project or missing column (pre-
  // migration) both fail open, matching the read-side filter exactly.
  const { data: targetProject } = await supabaseAdmin
    .from("projects")
    .select("*")
    .eq("id", projectId)
    .maybeSingle();
  if (targetProject && !isProjectSelectableBySession(targetProject as Project, session)) {
    return { success: false, error: "This project isn't available to your account." };
  }

  // Abeer, 2026-12-02: "remove that week lock logic as well" — a
  // Consultant's timesheet is hours + project + submit only.
  if (session.userType !== "consultant" && !(await checkWeekUnlocked(session, firstDateOfMonth))) {
    return {
      success: false,
      error: "You must fully submit last week (Mon-Fri) before entering hours for this week.",
    };
  }

  const { data: existing } = await supabaseAdmin
    .from("timesheet_entries")
    .select("id")
    .eq("employee_id", session.userId)
    .eq("project_id", projectId)
    .gte("entry_date", firstDateOfMonth)
    .lte("entry_date", firstDateOfMonth.slice(0, 7) + "-31")
    .limit(1)
    .maybeSingle();
  if (existing) return { success: true };

  const { error } = await supabaseAdmin.from("timesheet_entries").insert({
    employee_id: session.userId,
    entry_date: firstDateOfMonth,
    project_id: projectId,
    category: null,
    hours: 0,
    comment: "",
  });
  if (error) return { success: false, error: error.message };

  revalidatePath("/timesheet");
  return { success: true };
}

/**
 * Mirrors v1's row-level "Add a comment for this project" text box (the
 * plain input at the end of each project row, separate from the per-day
 * "C" comment button) — with one deliberate fix.
 *
 * v1's updateComment() finds the first day in the row with hours > 0 and
 * overwrites THAT entry's comment while forcing hours to 0 — a real bug
 * that can silently zero out logged hours if it lands on the wrong day.
 * This version only ever touches the `comment` column; hours are never
 * modified on any existing entry.
 */
export async function updateRowCommentAction(
  projectId: string,
  monthFirstDate: string,
  comment: string
): Promise<UpdateCellResult> {
  const session = await requireSession();

  const monthPrefix = monthFirstDate.slice(0, 7);
  const { data: entries } = await supabaseAdmin
    .from("timesheet_entries")
    .select("id, entry_date, hours")
    .eq("employee_id", session.userId)
    .eq("project_id", projectId)
    .gte("entry_date", `${monthPrefix}-01`)
    .lte("entry_date", `${monthPrefix}-31`);

  // Prefer the first day that actually has hours logged (matches v1's
  // intent), but never require it — falling back to any existing entry,
  // or creating a fresh 0-hour placeholder if the project has no rows yet
  // this month at all.
  const target =
    (entries ?? []).find((e) => Number(e.hours ?? 0) > 0) ?? (entries ?? [])[0];

  if (target) {
    const { error } = await supabaseAdmin
      .from("timesheet_entries")
      .update({ comment })
      .eq("id", target.id);
    if (error) return { success: false, error: error.message };
  } else {
    const { error } = await supabaseAdmin.from("timesheet_entries").insert({
      employee_id: session.userId,
      entry_date: monthFirstDate,
      project_id: projectId,
      category: null,
      hours: 0,
      comment,
    });
    if (error) return { success: false, error: error.message };
  }

  revalidatePath("/timesheet");
  return { success: true };
}

/** Mirrors v1's /timesheet/delete_project_entries for the current user. */
export async function deleteOwnProjectEntriesAction(target: CellTarget) {
  const session = await requireSession();
  // Defense-in-depth — the UI never calls this with a category target (only
  // ever { projectId, category: null }, removing a project row), but a
  // direct call shouldn't be able to erase a system-managed category's
  // auto-filled entries either.
  if (target.category && (SYSTEM_MANAGED_CATEGORIES as readonly string[]).includes(target.category)) {
    throw new Error(`${target.category} is filled automatically when a leave request is approved — it can't be deleted directly.`);
  }
  let q = supabaseAdmin
    .from("timesheet_entries")
    .delete()
    .eq("employee_id", session.userId);
  q = target.projectId ? q.eq("project_id", target.projectId) : q.eq("category", target.category as string);
  const { error } = await q;
  if (error) throw error;
  revalidatePath("/timesheet");
}
