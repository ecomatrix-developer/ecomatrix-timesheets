"use server";

import { revalidatePath, revalidateTag } from "next/cache";
import { requireSuperAdminOnly } from "@/lib/session";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { financialYearLabelForPeriodStart } from "@/lib/leavePolicy";
import { getLeaveBalancePeriodsForEmployee } from "@/lib/data";
import type { LeaveBalance } from "@/lib/types";

export interface LeaveBalanceActionResult {
  success: boolean;
  message: string;
}

/** Super-Admin-only read — every period ever assigned to one employee, for LeaveBalanceModal's periods list. */
export async function listLeaveBalancePeriodsAction(employeeId: string): Promise<LeaveBalance[]> {
  await requireSuperAdminOnly();
  return getLeaveBalancePeriodsForEmployee(employeeId);
}

/**
 * Super-Admin-only. Assigns (or edits) one employee's leave allocation for
 * one period — Abeer, 2026-11-26: "superadmin will add the leaves from
 * the manage roles ... give a proper option like start date end date."
 * Callable from both the Manage Roles table and the Leave page's
 * balance-editor panel (same LeaveBalanceModal component, same action).
 *
 * Abeer, 2026-12-02: "that calendar leaves assign is not working ... add
 * multiple calendar." Uniqueness used to be (employee_id, financial_year)
 * — financial_year is derived purely from period_start's YEAR, so a
 * SECOND period starting in the same calendar year (e.g. Aug-Dec, after
 * an existing Jan-Jul) collided on that key and silently overwrote the
 * first period instead of adding a second one (see
 * supabase_patch_34_leave_balances_multi_period.sql).
 *
 * 2026-12-02 (round 2): even after that migration genuinely ran (new
 * constraint confirmed present), a plain `.upsert(..., {onConflict:
 * "employee_id,period_start,period_end"})` still failed to create a
 * second, distinct period — PostgREST resolves an explicit `onConflict`
 * target against its OWN cached view of the table's constraints, and
 * that cache doesn't necessarily refresh just because the SQL editor ran
 * an ALTER TABLE (Supabase's own documented gotcha; needs a schema-cache
 * reload to pick up a brand-new constraint). Replaced with an explicit
 * select-then-update-or-insert — the same "select first, then branch"
 * pattern the rest of this codebase already uses for this exact reason
 * (see updateTimesheetCellAction in timesheetActions.ts) — which never
 * depends on PostgREST recognizing the constraint for conflict
 * resolution at all. The DB constraint still exists as a safety net
 * against a genuine race between two simultaneous saves; it's just no
 * longer the only thing standing between "works" and "silently didn't."
 */
export async function upsertLeaveBalanceAction(
  employeeId: string,
  periodStart: string,
  periodEnd: string,
  annualTotal: number,
  sickTotal: number
): Promise<LeaveBalanceActionResult> {
  const session = await requireSuperAdminOnly();

  if (!periodStart || !periodEnd) {
    return { success: false, message: "Pick both a period start and end date." };
  }
  if (periodEnd <= periodStart) {
    return { success: false, message: "Period end must be after the period start." };
  }
  if (!Number.isFinite(annualTotal) || annualTotal < 0 || !Number.isFinite(sickTotal) || sickTotal < 0) {
    return { success: false, message: "Annual and sick totals must be non-negative numbers." };
  }

  const financialYear = financialYearLabelForPeriodStart(periodStart);

  const { data: existing, error: selectError } = await supabaseAdmin
    .from("leave_balances")
    .select("id")
    .eq("employee_id", employeeId)
    .eq("period_start", periodStart)
    .eq("period_end", periodEnd)
    .maybeSingle();
  if (selectError) {
    if (selectError.code === "PGRST205") {
      return { success: false, message: "The leave balances table hasn't been set up yet. Contact your developer, then try again." };
    }
    return { success: false, message: selectError.message };
  }

  const writeError = existing
    ? (
        await supabaseAdmin
          .from("leave_balances")
          .update({
            financial_year: financialYear,
            annual_total: annualTotal,
            sick_total: sickTotal,
            updated_by: session.userId,
            updated_at: new Date().toISOString(),
          })
          .eq("id", existing.id)
      ).error
    : (
        await supabaseAdmin.from("leave_balances").insert({
          employee_id: employeeId,
          financial_year: financialYear,
          period_start: periodStart,
          period_end: periodEnd,
          annual_total: annualTotal,
          sick_total: sickTotal,
          created_by: session.userId,
          updated_by: session.userId,
          updated_at: new Date().toISOString(),
        })
      ).error;
  if (writeError) {
    return { success: false, message: writeError.message };
  }

  revalidatePath("/leave");
  revalidatePath("/manage_roles");
  revalidateTag("leave-balances");
  return { success: true, message: `Leave balance saved for ${periodStart} – ${periodEnd}.` };
}

/**
 * Super-Admin-only. Abeer, 2026-12-02: "give an option to delete that
 * calendar and if superadmin wants to add a new one then he can" — removes
 * one assigned period outright, so a mistaken or no-longer-wanted period
 * can be cleared instead of only ever being overwritten. The employee
 * falls back to whichever other period (if any) covers a given date, or
 * the 13/8 default if none do.
 */
export async function deleteLeaveBalanceAction(balanceId: string): Promise<LeaveBalanceActionResult> {
  await requireSuperAdminOnly();

  const { error } = await supabaseAdmin.from("leave_balances").delete().eq("id", balanceId);
  if (error) {
    return { success: false, message: error.message };
  }

  revalidatePath("/leave");
  revalidatePath("/manage_roles");
  revalidateTag("leave-balances");
  return { success: true, message: "Leave balance period deleted." };
}
