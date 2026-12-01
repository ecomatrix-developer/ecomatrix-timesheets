import { STANDARD_DAILY_HOURS, WEEK_GATE_ROLLOUT_DATE } from "./constants";
import { isWeekend, getPrecedingWeekdays } from "./dateUtils";

/**
 * Overtime rule (mirrors app.py exactly):
 *  - Weekend: ALL hours count as overtime.
 *  - Weekday: hours above STANDARD_DAILY_HOURS (7.75) count as overtime.
 */
export function computeDailyOvertime(dateStr: string, totalHours: number): number {
  if (isWeekend(dateStr)) return totalHours;
  return Math.max(0, totalHours - STANDARD_DAILY_HOURS);
}

/**
 * Sum of hours in a structured per-category comment breakdown (the JSON
 * array CommentModal writes for a project row — see its own docs). Returns
 * null when `comment` isn't a non-empty structured breakdown at all (plain
 * free text, empty, or a category row's comment) — callers should treat
 * null as "no breakdown to compare against", not as a mismatch.
 */
export function structuredCommentTotal(comment: string | null | undefined): number | null {
  const trimmed = (comment ?? "").trim();
  if (!trimmed || trimmed === "[]") return null;
  try {
    const parsed = JSON.parse(trimmed);
    if (!Array.isArray(parsed) || parsed.length === 0) return null;
    return parsed.reduce((sum: number, row) => sum + (Number(row?.hours) || 0), 0);
  } catch {
    return null;
  }
}

/**
 * True when a project row's saved hours no longer match its own structured
 * comment breakdown — e.g. the breakdown was saved via the modal (which
 * sets hours = sum of the breakdown), then the cell's hours were edited
 * directly afterward without reopening the modal. Both numbers must agree
 * before the day can be submitted.
 */
export function hasCommentMismatch(hours: number, comment: string | null | undefined): boolean {
  const total = structuredCommentTotal(comment);
  return total !== null && Math.abs(hours - total) > 0.001;
}

/**
 * Folds one raw timesheet_entries row into a date/row-keyed grid cell,
 * summing hours rather than overwriting — mirrors the same fix already
 * applied to PivotedEmployeeGrid and reportData.ts. Under normal editing
 * there's at most one row per (employee, date, project-or-category) via
 * updateTimesheetCellAction's select-then-update/insert pattern, but older
 * migrated data can still carry more than one raw row for the same cell;
 * a plain `=` assignment there silently drops every row but the last one
 * processed, showing a blank or short-handed cell on a date that
 * genuinely has hours. Abeer, 2026-12-01: "why its showing some of the
 * dates as blank because it should have shown the hours."
 */
export function mergeGridEntryCell<T extends { hours: number; comment: string }>(
  prev: T | undefined,
  hours: number,
  comment: string
): { hours: number; comment: string } {
  return {
    hours: (prev?.hours ?? 0) + hours,
    comment: prev?.comment ? (comment ? `${prev.comment}; ${comment}` : prev.comment) : comment,
  };
}

/** "Regular" (non-overtime) portion of a day's hours, used in PDF grids. */
export function computeDailyRegular(dateStr: string, totalHours: number): number {
  if (isWeekend(dateStr)) return 0;
  return Math.min(totalHours, STANDARD_DAILY_HOURS);
}

/**
 * PTO total = sum('PTO') + sum('PTO BANKING') across the entries, exactly
 * as v1 computes it (categories only, not 'Special Vacation Banking' etc.
 * which are distinct categories kept separate per the migration decision).
 */
export function computePtoTotal(
  entriesByCategory: Record<string, number>
): number {
  return (entriesByCategory["PTO"] ?? 0) + (entriesByCategory["PTO BANKING"] ?? 0);
}

/**
 * A saved comment "counts" for the submit-button gate unless it's empty or
 * an emptied structured breakdown ('[]') — matches v1's exact check in
 * both updateSubmitButtons() (client) and the /timesheet/submit_day route
 * (server).
 */
export function hasRequiredComment(comment: string | null | undefined): boolean {
  const trimmed = (comment ?? "").trim();
  return trimmed !== "" && trimmed !== "[]";
}

/**
 * New gating rule: a weekday (Mon-Fri) is only editable once every weekday
 * of the IMMEDIATELY PRECEDING Mon-Fri week has been submitted — i.e. an
 * employee can't move on to a new week before fully submitting the last
 * one. Weekends are exempt (always editable).
 *
 * Deliberately NOT retroactive: the gate only applies once the preceding
 * week itself starts on or after WEEK_GATE_ROLLOUT_DATE. Without this
 * anchor, every week already in progress when this feature ships (and any
 * brand-new employee's very first week, which has no prior week at all)
 * would be wrongly locked the instant this code runs.
 */
export function isWeekUnlocked(
  dateStr: string,
  submittedDates: ReadonlySet<string>
): boolean {
  if (isWeekend(dateStr)) return true;
  const priorWeekdays = getPrecedingWeekdays(dateStr);
  if (priorWeekdays[0] < WEEK_GATE_ROLLOUT_DATE) return true;
  return priorWeekdays.every((d) => submittedDates.has(d));
}

/**
 * Abeer, 2026-12-02: "wherever this special vacation banking is approved
 * and the hours are locked by super admin, so all the hours which they
 * fill above must be at least four or greater than four ... same goes
 * with ... full day leave at -7.75 ... fix this for weekends ... only if
 * in special vacation cases." When a day has a locked Special Vacation
 * Banking entry (half-day -4 or full-day -7.75, passed in as the
 * POSITIVE `bankingHours`), the real floor for that day is the banked
 * amount itself — not the flat weekday 7.75, and not weekend's normal
 * "no minimum" exemption either, since the whole point of banking is that
 * the employee genuinely worked at least that much for it to be banked.
 * `totalHoursExcludingOvertimeLogged` must already exclude the banking
 * entry itself (see timesheetActions.ts/TimesheetGrid.tsx), or it would
 * cancel out the very hours being checked against it.
 */
export function canSubmitDay(
  dateStr: string,
  totalHoursExcludingOvertimeLogged: number,
  bankingHours = 0
): { ok: boolean; reason?: string } {
  if (bankingHours > 0) {
    if (totalHoursExcludingOvertimeLogged < bankingHours) {
      return {
        ok: false,
        reason: `At least ${bankingHours} hours must be logged to cover the banked Special Vacation Work Day before this day can be submitted. Current total: ${totalHoursExcludingOvertimeLogged}`,
      };
    }
    return { ok: true };
  }
  if (isWeekend(dateStr)) {
    return { ok: true };
  }
  if (totalHoursExcludingOvertimeLogged < STANDARD_DAILY_HOURS) {
    return {
      ok: false,
      reason: `Standard hours for a weekday must be at least ${STANDARD_DAILY_HOURS}. Current total: ${totalHoursExcludingOvertimeLogged}`,
    };
  }
  return { ok: true };
}
