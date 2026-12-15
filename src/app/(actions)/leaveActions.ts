"use server";

import { revalidatePath, revalidateTag } from "next/cache";
import { requireSession, isSuperAdminOnly } from "@/lib/session";
import {
  getLeaveRequestById,
  getLeaveSummaryForEmployee,
  getLeaveRequestsForEmployee,
  getMedicalCertificateUploadedAtByEmployee,
  getUserById,
  getAdminAndSuperAdminEmails,
} from "@/lib/data";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { sendHtmlEmail } from "@/lib/mailer";
import { buildLeaveRequestEmail } from "@/lib/emailTemplates";
import {
  enumerateDateRange,
  isWhollyHalfDayRow,
  LEAVE_TYPE_TIMESHEET_CATEGORY,
  quarterRangeForDate,
  latestSickRequestCreatedAt,
  medicalCertSatisfiesCurrentSickLeave,
  MEDICAL_CERT_SICK_DAY_THRESHOLD,
  sumApprovedSickDaysInRange,
  sickDaysRequestedInRange,
} from "@/lib/leavePolicy";
import { isWeekend } from "@/lib/dateUtils";
import { STANDARD_DAILY_HOURS, ALLOW_BACKFILLED_LEAVE_REQUEST_DATES } from "@/lib/constants";
import type { LeaveType } from "@/lib/types";


const LEAVE_TYPES: LeaveType[] = [
  "sick",
  "casual",
  "annual",
  "unpaid",
  "other",
  "special_vacation_banking",
  "special_vacation",
];

/**
 * Abeer, 2026-11-29: "rename that timesheets category of vacation with
 * annual/earned leave so that its automatically linked when super admin
 * approves that" — the shared sync step for every path that can produce
 * an already-approved leave_requests row (decideLeaveRequestAction's
 * approve, and addLeaveForEmployeeAction which inserts pre-approved).
 * Writes straight through supabaseAdmin (a system write triggered by an
 * admin decision, not an employee's own edit), using the same
 * select-then-update-or-insert pattern as updateTimesheetCellAction in
 * timesheetActions.ts.
 */
interface SyncTimesheetResult {
  success: boolean;
  error?: string;
}

/**
 * Abeer, 2026-11-29: "if its a half day leave then dont auto submit it
 * because the hours are not 7.75... if its a full day then only auto
 * submit that particular... such as if its a full day sick leave for 1
 * dec it will be 7.75 in the sick leave in the timesheet and it will be
 * auto submitted and will be able to see that in the reports." A full day
 * off (Annual/Sick/Special Vacation usage — never Special Vacation
 * Banking, whose whole point is the employee STILL has real project
 * hours to log that day, full or half) genuinely sums to the standard
 * 7.75 all by itself, so there's nothing left for the employee to add —
 * safe to lock the whole day immediately, same as their own Submit
 * button. A half day only ever contributes 4 of the 7.75, so the day is
 * deliberately left open for them to fill the rest and submit themselves.
 * Mirrors submitDayAction's own total/snapshot shape exactly, but skips
 * every employee-facing validation (week-gate, required comments, etc.) —
 * this is a system-driven completion of a day the leave itself already
 * fully accounts for, not a user submitting their own work.
 */
async function autoSubmitFullDayLeave(employeeId: string, date: string): Promise<void> {
  const { data: already } = await supabaseAdmin
    .from("submitted_days")
    .select("id")
    .eq("employee_id", employeeId)
    .eq("entry_date", date)
    .maybeSingle();
  if (already) return;

  const { data: entries, error } = await supabaseAdmin
    .from("timesheet_entries")
    .select("hours, category, project_id, comment")
    .eq("employee_id", employeeId)
    .eq("entry_date", date);
  if (error) {
    console.error("autoSubmitFullDayLeave read failed:", error);
    return;
  }

  const totalHours = (entries ?? []).reduce((sum, e) => sum + Number(e.hours ?? 0), 0);
  const entriesSnapshot: Record<string, { hours: number; comment: string | null }> = {};
  for (const e of entries ?? []) {
    const key = e.project_id ?? e.category ?? "unknown";
    entriesSnapshot[key] = { hours: Number(e.hours ?? 0), comment: e.comment };
  }

  const { error: insertError } = await supabaseAdmin.from("submitted_days").insert({
    employee_id: employeeId,
    entry_date: date,
    total_hours: totalHours,
    entries_data: entriesSnapshot,
  });
  if (insertError) console.error("autoSubmitFullDayLeave insert failed:", insertError);
}

// Abeer, 2026-11-29: "i approved the leave... but can[not] see that hours
// automatically filled in the that emp timesheets" — root cause: every
// Supabase call below was fire-and-forget, never checking `error`, so a
// failure (e.g. supabase_patch_27 not actually run yet — missing
// locked_by_leave_request_id column, or the timesheet_entries category
// CHECK constraint still rejecting the renamed categories) silently did
// nothing while the approval itself still said "Request approved." Now
// every write is checked, and the first failure aborts and is reported
// back up to whoever approved it instead of vanishing.
async function syncTimesheetForApprovedLeave(request: {
  id: string;
  employee_id: string;
  start_date: string;
  end_date: string;
  leave_type: string;
  days_count: number;
  reason: string | null;
}): Promise<SyncTimesheetResult> {
  const mapping = LEAVE_TYPE_TIMESHEET_CATEGORY[request.leave_type];
  if (!mapping) return { success: true };

  const half = isWhollyHalfDayRow(request.start_date, request.end_date, request.days_count);
  const hours = mapping.sign * (half ? 4 : STANDARD_DAILY_HOURS);

  for (const date of enumerateDateRange(request.start_date, request.end_date)) {
    const { data: existing, error: selectError } = await supabaseAdmin
      .from("timesheet_entries")
      .select("id")
      .eq("employee_id", request.employee_id)
      .eq("entry_date", date)
      .eq("category", mapping.category)
      .maybeSingle();
    if (selectError) {
      console.error("syncTimesheetForApprovedLeave select failed:", selectError);
      return { success: false, error: `Couldn't sync the timesheet: ${selectError.message}` };
    }

    if (existing) {
      const { error: updateError } = await supabaseAdmin
        .from("timesheet_entries")
        .update({ hours, comment: request.reason ?? null, locked_by_leave_request_id: request.id })
        .eq("id", existing.id);
      if (updateError) {
        console.error("syncTimesheetForApprovedLeave update failed:", updateError);
        return { success: false, error: `Couldn't sync the timesheet: ${updateError.message}` };
      }
    } else {
      const { error: insertError } = await supabaseAdmin.from("timesheet_entries").insert({
        employee_id: request.employee_id,
        entry_date: date,
        project_id: null,
        category: mapping.category,
        hours,
        comment: request.reason ?? null,
        locked_by_leave_request_id: request.id,
      });
      if (insertError) {
        console.error("syncTimesheetForApprovedLeave insert failed:", insertError);
        return { success: false, error: `Couldn't sync the timesheet: ${insertError.message}` };
      }
    }

    // Full day off, taken from a category with nothing else to log
    // (sign === -1 is Special Vacation Banking, excluded — see the
    // function comment above) — lock the whole day immediately so it
    // shows up in Reports without the employee needing to submit it
    // themselves.
    if (mapping.sign === 1 && !half) {
      await autoSubmitFullDayLeave(request.employee_id, date);
    }
  }

  revalidatePath("/timesheet");
  revalidatePath("/reports");
  return { success: true };
}

export interface LeaveRequestState {
  error?: string;
  success?: boolean;
  // Abeer, 2026-11-29: "it will show one warning that leaves are over
  // somewhat" — set only when the overflow pass below actually converted
  // one or more days to Unpaid.
  warning?: string;
}

interface DayPlanInput {
  date: string;
  leave_type: unknown;
  half: unknown;
}

interface DaySegment {
  startDate: string;
  endDate: string;
  leaveType: LeaveType;
  daysCount: number;
  half: boolean;
  // Abeer, 2026-11-29: "instead of going it to negative make it start
  // increase the counter of unpaid leaves automatically" — true when this
  // segment's leaveType was flipped to "unpaid" by the overflow pass
  // below, as opposed to the employee deliberately choosing Unpaid.
  autoConverted: boolean;
  originalType?: "annual" | "sick";
}

/**
 * Abeer, 2026-11-27: "along with the type add that sick annual unpaid so
 * that they can select on which day they need to take which leave" — each
 * date in the picked range can now have its own leave type and its own
 * half/full flag, so one form submission can turn into several
 * leave_requests rows: one per contiguous run of dates sharing BOTH the
 * same leave type AND the same half/full flag. Re-derives everything from
 * the actual date range server side rather than trusting the client's
 * grouping/totals — same reasoning as the past-date guard below.
 *
 * Abeer, 2026-11-27 (follow-up): "on calender its not showing proper half
 * day and full day" — this used to group by leave type alone, so a single
 * half day in the middle of an otherwise-full range got silently merged
 * into one row spanning the whole range with one aggregate days_count,
 * and the calendar had no way to tell which specific day inside it was
 * actually half. Splitting on the half flag too means every row is either
 * "every day in this range is full" or "every day in this range is
 * half" — never a mix — so the calendar can correctly infer which from
 * days_count alone (see isWhollyHalfDayRow in leavePolicy.ts).
 */
function buildSegments(
  startDate: string,
  endDate: string,
  rawDayPlans: unknown,
  // Abeer, 2026-11-29: "when sick leaves and annual/earned leaves are
  // over... instead of going it to negative make it start increase the
  // counter of unpaid leaves automatically" — only passed by
  // createLeaveRequestAction (self-service requests); addLeaveForEmployeeAction
  // is an explicit admin override and always omits it, trusting the Super
  // Admin's own judgement.
  remaining?: { annual: number; sick: number },
  // Abeer, 2026-12-02: "special vacation leave day" should only be
  // requestable up to however many "special vacation work day" requests
  // have actually been approved and not yet spent — the live
  // special_vacation_banked - special_vacation_used balance, passed only
  // by createLeaveRequestAction. Omitted (undefined) skips the check
  // entirely, same admin-override reasoning as `remaining` above.
  specialVacationAvailable?: number
): DaySegment[] | { error: string } {
  if (!Array.isArray(rawDayPlans)) return { error: "Missing day-by-day leave selections." };

  const validDates = enumerateDateRange(startDate, endDate);
  const byDate = new Map<string, { leaveType: LeaveType; half: boolean }>();
  for (const raw of rawDayPlans as DayPlanInput[]) {
    if (!raw || typeof raw.date !== "string") continue;
    if (!validDates.includes(raw.date)) continue; // outside the picked range — ignore, don't trust
    if (typeof raw.leave_type !== "string" || !LEAVE_TYPES.includes(raw.leave_type as LeaveType)) continue;
    const leaveType = raw.leave_type as LeaveType;
    // Abeer, 2026-12-02: "special vacation workday" is always a weekend
    // worked; "special vacation leave day" is always a weekday taken off
    // — neither ever has a half-day version ("we'll only give full days
    // for special workday and the leave for that").
    const isSpecialVacationType = leaveType === "special_vacation" || leaveType === "special_vacation_banking";
    byDate.set(raw.date, { leaveType, half: isSpecialVacationType ? false : raw.half === true });
  }

  // Abeer, 2026-12-15: "if in a continuous vacation like where weekend is
  // falling in between then exclude them ... fri sat sun mon leave then
  // fri and mon it should ask for the type not for sat sun because they
  // are already leaves" — a weekend date strictly INSIDE the picked range
  // is already a non-working day: it needs no leave-type selection and
  // shouldn't consume any balance or appear as its own row. Only a
  // weekend at the very start or end of the picked range is still treated
  // as a deliberate selection (e.g. a Special Vacation Work Day/Leave day
  // request, which is always dated exactly on a weekend/weekday).
  const isInteriorWeekend = (d: string) => isWeekend(d) && d !== startDate && d !== endDate;
  const requestedDates = validDates.filter((d) => !isInteriorWeekend(d));

  // Every requested date must have a valid plan — a gap means the client
  // sent something malformed/tampered with, not a real request.
  if (requestedDates.some((d) => !byDate.has(d))) {
    return { error: "Each date in the range needs a leave type. Please try again." };
  }

  // Abeer, 2026-12-02: "only they can ask for special vacation workday on
  // weekend... only leave day is allowed and only when there is a
  // workday" — server-side source of truth; the client's own picker
  // mirrors this to avoid a round trip, but this is what's actually
  // enforced.
  for (const date of requestedDates) {
    const plan = byDate.get(date)!;
    if (plan.leaveType === "special_vacation_banking" && !isWeekend(date)) {
      return { error: `Special Vacation Work Day can only be requested for a weekend date (${date} is a weekday).` };
    }
    if (plan.leaveType === "special_vacation" && isWeekend(date)) {
      return { error: `Special Vacation Leave day can only be requested for a weekday (${date} is a weekend).` };
    }
  }

  // Abeer, 2026-12-02: "so then only their special vacation leave day
  // they'll be opening to see" — the client already hides this option
  // once the balance is 0, but a direct action call could still send it,
  // so re-check the live balance here too.
  if (specialVacationAvailable !== undefined) {
    const specialVacationDaysRequested = requestedDates.filter(
      (d) => byDate.get(d)!.leaveType === "special_vacation"
    ).length;
    if (specialVacationDaysRequested > specialVacationAvailable) {
      return {
        error: "You don't have enough approved Special Vacation Work Day balance for this many Leave day(s).",
      };
    }
  }

  // Overflow pass: walk the range in date order, spending down the
  // employee's actual remaining Annual/Sick balance; the moment either
  // would go negative, every subsequent day of that original type for
  // the rest of this request becomes Unpaid instead (flagged so the UI
  // can say why).
  const autoConvertedDates = new Set<string>();
  const originalTypeByDate = new Map<string, "annual" | "sick">();
  if (remaining) {
    let remainingAnnual = remaining.annual;
    let remainingSick = remaining.sick;
    for (const date of requestedDates) {
      const plan = byDate.get(date)!;
      const amount = plan.half ? 0.5 : 1;
      if (plan.leaveType === "annual") {
        if (remainingAnnual - amount < 0) {
          byDate.set(date, { ...plan, leaveType: "unpaid" });
          autoConvertedDates.add(date);
          originalTypeByDate.set(date, "annual");
        } else {
          remainingAnnual -= amount;
        }
      } else if (plan.leaveType === "sick") {
        if (remainingSick - amount < 0) {
          byDate.set(date, { ...plan, leaveType: "unpaid" });
          autoConvertedDates.add(date);
          originalTypeByDate.set(date, "sick");
        } else {
          remainingSick -= amount;
        }
      }
    }
  }

  const segments: DaySegment[] = [];
  for (const date of requestedDates) {
    const plan = byDate.get(date)!;
    const amount = plan.half ? 0.5 : 1;
    const autoConverted = autoConvertedDates.has(date);
    const originalType = originalTypeByDate.get(date);
    const last = segments[segments.length - 1];
    if (
      last &&
      last.leaveType === plan.leaveType &&
      last.half === plan.half &&
      last.autoConverted === autoConverted &&
      last.originalType === originalType &&
      last.endDate < date
    ) {
      // Extends the current run only when it's truly the next calendar
      // day after the run's last date — requestedDates skips any interior
      // weekend, so a Friday/Monday pair deliberately does NOT merge into
      // one run here; each stays its own segment/day.
      const nextDay = new Date(`${last.endDate}T00:00:00Z`);
      nextDay.setUTCDate(nextDay.getUTCDate() + 1);
      if (nextDay.toISOString().slice(0, 10) === date) {
        last.endDate = date;
        last.daysCount += amount;
        continue;
      }
    }
    segments.push({
      startDate: date,
      endDate: date,
      leaveType: plan.leaveType,
      daysCount: amount,
      half: plan.half,
      autoConverted,
      originalType,
    });
  }
  return segments;
}

/**
 * Any authenticated user. Submits a leave request for themselves only —
 * there's no employeeId parameter, it's always session.userId. Will fail
 * with a friendly message if supabase_patch_10_leave_requests.sql hasn't
 * been run yet (missing table).
 */
export async function createLeaveRequestAction(
  _prevState: LeaveRequestState,
  formData: FormData
): Promise<LeaveRequestState> {
  const session = await requireSession();
  // Abeer, 2026-12-02: "there would be no leave portal for consultant" —
  // same defense-in-depth as /leave/page.tsx's redirect, in case this
  // action is ever called directly.
  if (session.userType === "consultant") {
    return { error: "Leave requests aren't available for Consultants." };
  }

  const startDate = String(formData.get("start_date") ?? "");
  const endDate = String(formData.get("end_date") ?? "");
  const reason = String(formData.get("reason") ?? "").trim();

  if (!startDate || !endDate) {
    return { error: "Pick both a start and end date." };
  }
  // Defense-in-depth for the same rule the date pickers already enforce
  // client-side (2026-11-26: "the start must always be loaded as today so
  // that no one selects ths day older") — India runs ahead of UTC, so a
  // UTC "today" here is never later than the submitter's own local today.
  // Abeer, 2026-11-30: temporarily lifted so employees can backfill older
  // dates while everyone catches the tool up — see
  // ALLOW_BACKFILLED_LEAVE_REQUEST_DATES in constants.ts to revert.
  const todayIso = new Date().toISOString().slice(0, 10);
  if (!ALLOW_BACKFILLED_LEAVE_REQUEST_DATES && startDate < todayIso) {
    return { error: "Start date can't be in the past." };
  }
  if (endDate < startDate) {
    return { error: "End date can't be before the start date." };
  }

  let rawDayPlans: unknown = [];
  const rawField = formData.get("day_plans");
  if (typeof rawField === "string" && rawField) {
    try {
      rawDayPlans = JSON.parse(rawField);
    } catch {
      return { error: "Could not read the day-by-day leave selections. Please try again." };
    }
  }

  // Abeer, 2026-11-29: "again i requested 8 sick leaves together, the
  // submit button was still there... as soon as its greater 3 then ask
  // for the upload feature" — the cert gate used to only ever look at
  // ALREADY-APPROVED sick days, so a brand-new, never-before-approved
  // batch of 8 sick days in one submission sailed right through (nothing
  // approved yet to trip it). It now also counts the days THIS submission
  // itself is asking for, same count the day-by-day picker already shows.
  const draftSickDays = Array.isArray(rawDayPlans)
    ? (rawDayPlans as DayPlanInput[]).reduce(
        (sum, raw) => (raw && raw.leave_type === "sick" ? sum + (raw.half === true ? 0.5 : 1) : sum),
        0
      )
    : 0;

  // Abeer, 2026-11-29: "it should not allow to submit for request as well
  // make it like it should grey out submit button... then only the
  // submit button appears there" — server-side mirror of the client's
  // disabled Submit button (defense-in-depth — a direct action call could
  // otherwise bypass it).
  const quarter = quarterRangeForDate();
  const [myRequestsForCertCheck, certUploadedAtMap] = await Promise.all([
    getLeaveRequestsForEmployee(session.userId),
    getMedicalCertificateUploadedAtByEmployee(quarter.start).catch(() => ({}) as Record<string, string>),
  ]);
  // Abeer, 2026-11-29 (round 2): "even if i took 3 days in quarter, if
  // again i am requesting more sick leaves in that same quarter grey out
  // that submit" — requestedSickDaysThisQuarter counts PENDING sick
  // requests too (not just approved), so this catches it without waiting
  // on a Super Admin's decision.
  const requestedSickDaysThisQuarter = sickDaysRequestedInRange(
    myRequestsForCertCheck,
    session.userId,
    quarter.start,
    quarter.end
  );
  const crossesThresholdWithThisSubmission =
    requestedSickDaysThisQuarter + draftSickDays >= MEDICAL_CERT_SICK_DAY_THRESHOLD;
  const certSatisfied = medicalCertSatisfiesCurrentSickLeave(
    latestSickRequestCreatedAt(myRequestsForCertCheck, session.userId, quarter.start),
    certUploadedAtMap[session.userId] ?? null
  );
  if (crossesThresholdWithThisSubmission && !certSatisfied) {
    return {
      error: "You've crossed the quarterly sick-day threshold — upload a medical certificate before submitting a new request.",
    };
  }

  // Abeer, 2026-11-29: "when sick leaves and annual/earned leaves are
  // over like they are finished and user again applies for that instead
  // of going it to negative make it start increase the counter of unpaid
  // leaves automatically" — remaining balance as of right now; the
  // overflow pass in buildSegments spends it down day by day.
  // Resolved against the REQUEST's own start date, not today's date — a
  // request into a future-assigned period (e.g. next year's allotment)
  // must be checked against THAT period's balance, not whatever period
  // happens to cover today. Using "today" here was the bug behind "Only
  // 0 annual days left" on a request that actually falls in a period
  // where the employee has plenty left.
  const mySummary = await getLeaveSummaryForEmployee(session.userId, startDate);
  const remaining = {
    annual: Math.max(mySummary.annual_total - mySummary.annual_used, 0),
    sick: Math.max(mySummary.sick_total - mySummary.sick_used, 0),
  };

  const specialVacationAvailable = Math.max(mySummary.special_vacation_banked - mySummary.special_vacation_used, 0);
  const segmentsResult = buildSegments(startDate, endDate, rawDayPlans, remaining, specialVacationAvailable);
  if ("error" in segmentsResult) return { error: segmentsResult.error };
  const segments = segmentsResult;

  const { error } = await supabaseAdmin.from("leave_requests").insert(
    segments.map((seg) => ({
      employee_id: session.userId,
      start_date: seg.startDate,
      end_date: seg.endDate,
      leave_type: seg.leaveType,
      day_type: "full",
      days_count: seg.daysCount,
      reason: reason || null,
      auto_converted_to_unpaid: seg.autoConverted,
    }))
  );
  if (error) {
    if (error.code === "PGRST205") {
      return {
        error: "The leave portal hasn't been set up yet. Contact your developer, then try again.",
      };
    }
    if (error.code === "42703") {
      // auto_converted_to_unpaid column missing — supabase_patch_27 not run
      // yet. Retry once without it rather than hard-failing every request.
      const { error: retryError } = await supabaseAdmin.from("leave_requests").insert(
        segments.map((seg) => ({
          employee_id: session.userId,
          start_date: seg.startDate,
          end_date: seg.endDate,
          leave_type: seg.leaveType,
          day_type: "full",
          days_count: seg.daysCount,
          reason: reason || null,
        }))
      );
      if (retryError) return { error: retryError.message };
    } else {
      return { error: error.message };
    }
  }

  // Abeer, 2026-11-29: "it will show one warning that leaves are over
  // somewhat" — one message per balance that actually ran out.
  const convertedAnnualDays = segments
    .filter((s) => s.autoConverted && s.originalType === "annual")
    .reduce((sum, s) => sum + s.daysCount, 0);
  const convertedSickDays = segments
    .filter((s) => s.autoConverted && s.originalType === "sick")
    .reduce((sum, s) => sum + s.daysCount, 0);
  const warnings: string[] = [];
  if (convertedAnnualDays > 0) {
    warnings.push(
      `${convertedAnnualDays} day${convertedAnnualDays === 1 ? "" : "s"} of Annual/Earned leave applied as Unpaid — your balance for this period is exhausted.`
    );
  }
  if (convertedSickDays > 0) {
    warnings.push(
      `${convertedSickDays} day${convertedSickDays === 1 ? "" : "s"} of Sick leave applied as Unpaid — your balance for this period is exhausted.`
    );
  }

  // One notification email per segment (a request that mixes leave types
  // across the range is really several distinct requests, each needing
  // its own approval) — sent one after another rather than in parallel,
  // same "awaited, not fire-and-forget" reasoning as contactActions.ts (a
  // Vercel function can freeze right after returning, before an
  // un-awaited send has actually gone out).
  // timeZone pinned to IST — without it this renders in the server's own
  // clock (UTC on hosting), showing a time ~5:30h behind what actually
  // happened.
  const submittedAt = new Date().toLocaleString("en-IN", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "Asia/Kolkata",
  });
  for (const seg of segments) {
    const { subject, html, text } = buildLeaveRequestEmail({
      employeeName: session.name,
      employeeUsername: session.username,
      startDate: seg.startDate,
      endDate: seg.endDate,
      dayType: seg.half ? "half" : "full",
      daysCount: seg.daysCount,
      leaveType: seg.leaveType,
      reason,
      submittedAt,
    });
    // Abeer, 2026-11-27: every Admin + Super Admin gets notified.
    const recipients = await getAdminAndSuperAdminEmails().catch(() => []);
    if (recipients.length > 0) {
      await sendHtmlEmail(recipients, subject, html, text).catch(() => {});
    }
  }

  revalidatePath("/leave");
  revalidatePath("/timesheet");
  revalidateTag("leave-requests");
  return { success: true, warning: warnings.length > 0 ? warnings.join(" ") : undefined };
}

interface AdminLeaveEntryInput {
  date: unknown;
  leave_type: unknown;
  half: unknown;
}

/**
 * Super Admin only — Abeer, 2026-11-27: "figure out a way to hard code a
 * half day or full day leave for any employee for the ones formal
 * request is not received. Ex - late coming for 3 days in a month, or
 * any other scenario." Unlike createLeaveRequestAction, the dates here
 * are each entered independently (not a contiguous start/end range) —
 * "3 days in a month" are rarely consecutive — so this inserts one
 * leave_requests row per date, already approved (there's no employee
 * request behind it to decide), flagged added_by_admin so it's clearly
 * labeled everywhere it shows up. No past-date guard: the whole point is
 * recording something that already happened.
 */
export async function addLeaveForEmployeeAction(
  employeeId: string,
  _prevState: LeaveRequestState,
  formData: FormData
): Promise<LeaveRequestState> {
  const session = await requireSession();
  if (!isSuperAdminOnly(session)) {
    return { error: "Only a Super Admin can add a leave entry for someone else." };
  }
  if (!employeeId) return { error: "Pick an employee." };

  const reason = String(formData.get("reason") ?? "").trim();
  let rawEntries: unknown = [];
  const rawField = formData.get("entries");
  if (typeof rawField === "string" && rawField) {
    try {
      rawEntries = JSON.parse(rawField);
    } catch {
      return { error: "Could not read the date entries. Please try again." };
    }
  }
  if (!Array.isArray(rawEntries) || rawEntries.length === 0) {
    return { error: "Add at least one date." };
  }

  const dateFormat = /^\d{4}-\d{2}-\d{2}$/;
  const byDate = new Map<string, { leaveType: LeaveType; half: boolean }>();
  for (const raw of rawEntries as AdminLeaveEntryInput[]) {
    if (!raw || typeof raw.date !== "string" || !dateFormat.test(raw.date)) continue;
    if (typeof raw.leave_type !== "string" || !LEAVE_TYPES.includes(raw.leave_type as LeaveType)) continue;
    const leaveType = raw.leave_type as LeaveType;
    // Abeer, 2026-12-02: "make those work day and leave day logic along
    // with weekends and weekday logic and half day removal inside the
    // superadmin add leave for employee as its working properly in the
    // users view" — same rules buildSegments enforces for the employee's
    // own request form, applied here too.
    const isSpecialVacationType = leaveType === "special_vacation" || leaveType === "special_vacation_banking";
    if (leaveType === "special_vacation_banking" && !isWeekend(raw.date)) {
      return { error: `Special Vacation Work Day can only be for a weekend date (${raw.date} is a weekday).` };
    }
    if (leaveType === "special_vacation" && isWeekend(raw.date)) {
      return { error: `Special Vacation Leave day can only be for a weekday (${raw.date} is a weekend).` };
    }
    byDate.set(raw.date, { leaveType, half: isSpecialVacationType ? false : raw.half === true });
  }
  if (byDate.size === 0) {
    return { error: "Add at least one valid date." };
  }

  const nowIso = new Date().toISOString();
  const { data: inserted, error } = await supabaseAdmin
    .from("leave_requests")
    .insert(
      [...byDate.entries()].map(([date, plan]) => ({
        employee_id: employeeId,
        start_date: date,
        end_date: date,
        leave_type: plan.leaveType,
        day_type: "full",
        days_count: plan.half ? 0.5 : 1,
        status: "approved",
        added_by_admin: true,
        decided_by: session.userId,
        decided_at: nowIso,
        decision_note: reason || null,
        reason: reason || null,
      }))
    )
    .select("id, employee_id, start_date, end_date, leave_type, days_count, reason");
  if (error) {
    if (error.code === "PGRST205") {
      return { error: "This needs supabase_patch_26_admin_added_leave.sql run first. Contact your developer." };
    }
    if (error.code === "23503") {
      return { error: "That employee no longer exists." };
    }
    return { error: error.message };
  }

  // Already "approved" above (no separate decide step exists for these) —
  // sync each one straight into the employee's timesheet, same as
  // decideLeaveRequestAction's approve path.
  const syncErrors: string[] = [];
  for (const row of inserted ?? []) {
    const result = await syncTimesheetForApprovedLeave(row);
    if (!result.success && result.error) syncErrors.push(result.error);
  }

  revalidatePath("/leave");
  revalidateTag("leave-requests");
  if (syncErrors.length > 0) {
    // The leave row(s) themselves are already saved/approved — only the
    // timesheet sync failed — so this is a warning (keeps the modal
    // closing/refreshing like a normal success), not a hard error.
    return {
      success: true,
      warning: `Leave added, but ${syncErrors.length} timesheet row(s) failed to sync: ${syncErrors[0]}`,
    };
  }
  return { success: true };
}

/**
 * Super Admin only — Abeer, 2026-11-29: "add an option for leaves like if
 * they select 26 january and then option to select the emp from the list
 * give an option for select all at the top so that when selected all of
 * them employee will get that particular dates statutory holiday marked
 * as 7.75... users cant fill in these options of statutory holiday as
 * well it will via admin and automatically in each emp it will be
 * shown... it will happen for annual sick unpaid so this option for
 * statutory holiday... will be greyed out so that emps cant fill in those
 * values." One date, any number of employees at once — the inverse shape
 * of addLeaveForEmployeeAction above (one employee, many dates) — each
 * employee gets their own pre-approved, added_by_admin "statutory_holiday"
 * row, synced into their timesheet exactly like any other approved leave
 * (full day auto-submits via syncTimesheetForApprovedLeave, same as
 * Annual/Sick/Special Vacation usage).
 */
export async function addStatutoryHolidayForEmployeesAction(
  employeeIds: string[],
  date: string,
  half: boolean,
  comment: string
): Promise<{ success: boolean; message: string }> {
  const session = await requireSession();
  if (!isSuperAdminOnly(session)) {
    return { success: false, message: "Only a Super Admin can declare a Statutory Holiday." };
  }

  const dateFormat = /^\d{4}-\d{2}-\d{2}$/;
  if (!dateFormat.test(date)) {
    return { success: false, message: "Pick a date." };
  }
  const uniqueEmployeeIds = [...new Set(employeeIds.filter(Boolean))];
  if (uniqueEmployeeIds.length === 0) {
    return { success: false, message: "Select at least one employee." };
  }

  const trimmedComment = comment.trim();
  const nowIso = new Date().toISOString();
  const { data: inserted, error } = await supabaseAdmin
    .from("leave_requests")
    .insert(
      uniqueEmployeeIds.map((employeeId) => ({
        employee_id: employeeId,
        start_date: date,
        end_date: date,
        leave_type: "statutory_holiday",
        day_type: "full",
        days_count: half ? 0.5 : 1,
        status: "approved",
        added_by_admin: true,
        decided_by: session.userId,
        decided_at: nowIso,
        decision_note: trimmedComment || null,
        reason: trimmedComment || null,
      }))
    )
    .select("id, employee_id, start_date, end_date, leave_type, days_count, reason");
  if (error) {
    if (error.code === "PGRST205" || error.code === "23514") {
      return {
        success: false,
        message: "This needs supabase_patch_28_statutory_holiday.sql run first. Contact your developer.",
      };
    }
    if (error.code === "23503") {
      return { success: false, message: "One of those employees no longer exists." };
    }
    return { success: false, message: error.message };
  }

  const syncErrors: string[] = [];
  for (const row of inserted ?? []) {
    const result = await syncTimesheetForApprovedLeave(row);
    if (!result.success && result.error) syncErrors.push(result.error);
  }

  revalidatePath("/leave");
  revalidateTag("leave-requests");
  const count = inserted?.length ?? uniqueEmployeeIds.length;
  if (syncErrors.length > 0) {
    return {
      success: true,
      message: `Statutory Holiday added for ${count} employee(s), but ${syncErrors.length} timesheet row(s) failed to sync: ${syncErrors[0]}`,
    };
  }
  return { success: true, message: `Statutory Holiday added for ${count} employee(s).` };
}

/**
 * Super Admin only (fallback-aware) — Abeer, 2026-11-22: "make sure only
 * superadmins are able to see that, normal admins cant they can only
 * request." A plain Admin can still submit their own leave requests via
 * createLeaveRequestAction above, just never decide anyone else's.
 */
export async function decideLeaveRequestAction(
  requestId: string,
  decision: "approved" | "rejected",
  note?: string
): Promise<{ success: boolean; message: string }> {
  const session = await requireSession();
  if (!isSuperAdminOnly(session)) {
    return { success: false, message: "Only a Super Admin can approve or reject leave requests." };
  }

  const request = await getLeaveRequestById(requestId);
  if (!request) return { success: false, message: "Request not found." };
  if (request.status !== "pending") {
    return { success: false, message: "This request has already been decided." };
  }

  const { error } = await supabaseAdmin
    .from("leave_requests")
    .update({
      status: decision,
      decided_by: session.userId,
      decided_at: new Date().toISOString(),
      decision_note: note || null,
    })
    .eq("id", requestId);
  if (error) return { success: false, message: error.message };

  // Abeer, 2026-11-29: "it will be automatically linked when super admin
  // approves that" — only on approval; a reject leaves the timesheet
  // untouched.
  let syncWarning = "";
  if (decision === "approved") {
    const syncResult = await syncTimesheetForApprovedLeave(request);
    if (!syncResult.success && syncResult.error) {
      syncWarning = ` ${syncResult.error}`;
    }

    // Abeer, 2026-11-29: "the superadmin must be notified as well that
    // medical certificate is needed" — fires once this approval itself
    // pushes the employee over the quarterly threshold with no (fresh)
    // certificate yet covering it; harmless to re-send on a later
    // approval too, since it's still true until they actually upload one.
    if (request.leave_type === "sick") {
      const quarter = quarterRangeForDate();
      const [employeeRequests, certMap] = await Promise.all([
        getLeaveRequestsForEmployee(request.employee_id),
        getMedicalCertificateUploadedAtByEmployee(quarter.start).catch(() => ({}) as Record<string, string>),
      ]);
      const sickDaysThisQuarter = sumApprovedSickDaysInRange(
        employeeRequests,
        request.employee_id,
        quarter.start,
        quarter.end
      );
      const certSatisfied = medicalCertSatisfiesCurrentSickLeave(
        latestSickRequestCreatedAt(employeeRequests, request.employee_id, quarter.start),
        certMap[request.employee_id] ?? null
      );
      if (sickDaysThisQuarter >= MEDICAL_CERT_SICK_DAY_THRESHOLD && !certSatisfied) {
        const employee = await getUserById(request.employee_id).catch(() => null);
        const employeeName = employee?.name ?? "An employee";
        const certRecipients = await getAdminAndSuperAdminEmails().catch(() => []);
        if (certRecipients.length > 0) {
          await sendHtmlEmail(
            certRecipients,
            `Medical certificate needed — ${employeeName}`,
            `<p>${employeeName} has taken ${sickDaysThisQuarter} sick day(s) this quarter and has no medical certificate on file covering it. They won't be able to submit new leave requests until one is uploaded.</p>`,
            `${employeeName} has taken ${sickDaysThisQuarter} sick day(s) this quarter with no medical certificate on file covering it.`
          ).catch(() => {});
        }
      }
    }
  }

  revalidatePath("/leave");
  revalidateTag("leave-requests");
  return { success: true, message: `Request ${decision}.${syncWarning}` };
}

/**
 * Super Admin only — Abeer, 2026-11-29: "i approved the leave... but
 * can[not] see that hours automatically filled in the that emp
 * timesheets" — a request already sitting at status "approved" (from
 * before syncTimesheetForApprovedLeave existed, or from a run that failed
 * silently before error-checking was added above) never gets touched by
 * decideLeaveRequestAction again — that only fires on a pending->approved
 * transition. This lets a Super Admin retry the sync for an
 * already-approved request without faking a reject+reapprove round trip.
 */
export async function resyncLeaveTimesheetAction(
  requestId: string
): Promise<{ success: boolean; message: string }> {
  const session = await requireSession();
  if (!isSuperAdminOnly(session)) {
    return { success: false, message: "Only a Super Admin can do that." };
  }

  const request = await getLeaveRequestById(requestId);
  if (!request) return { success: false, message: "Request not found." };
  if (request.status !== "approved") {
    return { success: false, message: "Only an approved request can be resynced." };
  }

  const result = await syncTimesheetForApprovedLeave(request);
  if (!result.success) {
    return { success: false, message: result.error ?? "Resync failed." };
  }
  return { success: true, message: "Timesheet resynced." };
}

/**
 * Super Admin only — Abeer, 2026-11-29: "give an option to delete that
 * leave data as well from the superadmin view, because now its still
 * showing the leave there as 7.75 hours in there so i want it to be
 * clear when... we can delete the older leaves data and the holidays and
 * sick leaves all hours from each users timesheets so that its clean
 * when needed." Deleting a leave request also reverses whatever it
 * auto-filled: removes the exact timesheet_entries row(s) this request
 * (and only this request — matched via locked_by_leave_request_id, never
 * just date+category, so a different request's entry is never touched)
 * wrote, and un-submits any date whose total just changed because of
 * that removal — otherwise a submitted day's stored total_hours would
 * silently go stale (still counting hours that no longer exist).
 */
export async function deleteLeaveRequestAction(requestId: string): Promise<{ success: boolean; message: string }> {
  const session = await requireSession();
  if (!isSuperAdminOnly(session)) {
    return { success: false, message: "Only a Super Admin can delete a leave request." };
  }

  const request = await getLeaveRequestById(requestId);
  if (!request) return { success: false, message: "Request not found." };

  const { data: linkedEntries, error: findErr } = await supabaseAdmin
    .from("timesheet_entries")
    .select("id, entry_date")
    .eq("locked_by_leave_request_id", requestId);
  if (findErr) return { success: false, message: findErr.message };

  if (linkedEntries && linkedEntries.length > 0) {
    const { error: delEntriesErr } = await supabaseAdmin
      .from("timesheet_entries")
      .delete()
      .in("id", linkedEntries.map((e) => e.id));
    if (delEntriesErr) return { success: false, message: delEntriesErr.message };

    const dates = linkedEntries.map((e) => e.entry_date);
    const { error: delSubmittedErr } = await supabaseAdmin
      .from("submitted_days")
      .delete()
      .eq("employee_id", request.employee_id)
      .in("entry_date", dates);
    if (delSubmittedErr) return { success: false, message: delSubmittedErr.message };
  }

  const { error } = await supabaseAdmin.from("leave_requests").delete().eq("id", requestId);
  if (error) return { success: false, message: error.message };

  revalidatePath("/leave");
  revalidatePath("/timesheet");
  revalidatePath("/reports");
  revalidateTag("leave-requests");
  return {
    success: true,
    message:
      linkedEntries && linkedEntries.length > 0
        ? "Leave request deleted — the timesheet hours it filled in were cleared and the affected day(s) reopened."
        : "Leave request deleted.",
  };
}

/**
 * Full two-way thread (supabase_patch_18) — Abeer, 2026-11-22: "if user
 * want he can reply there as well to the same thread so make that enable
 * for leaves as well as contact us." Either the request's own submitter —
 * an Admin requesting leave is just another requester here, same as an
 * Employee/Intern/Consultant/etc (2026-11-22: "admins also will request or
 * send contact like employees and others") — or a Super Admin, can keep
 * adding messages, independent of the approve/reject decision. Only the
 * DECIDE side (approve/reject, and reading/replying on someone ELSE's
 * request) stays Super-Admin-only. In-app only, never emailed.
 */
export async function addLeaveRequestMessageAction(
  requestId: string,
  message: string
): Promise<{ success: boolean; message: string }> {
  const session = await requireSession();
  const trimmed = message.trim();
  if (!trimmed) return { success: false, message: "Write a message first." };

  const request = await getLeaveRequestById(requestId);
  if (!request) return { success: false, message: "Request not found." };

  if (!isSuperAdminOnly(session) && request.employee_id !== session.userId) {
    return { success: false, message: "You don't have permission to do that." };
  }

  const { error } = await supabaseAdmin.from("leave_request_messages").insert({
    request_id: requestId,
    sender_id: session.userId,
    message: trimmed,
  });
  if (error) {
    if (error.code === "PGRST205") {
      return { success: false, message: "Replies haven't been set up yet. Contact your developer, then try again." };
    }
    return { success: false, message: error.message };
  }

  revalidatePath("/leave");
  revalidateTag("leave-requests");
  return { success: true, message: "Message sent." };
}
