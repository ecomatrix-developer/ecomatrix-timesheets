// Timesheet category rows shown in employee, admin, and report grids.

// Abeer, 2026-11-29: "rename that timesheets category of vacation with
// annual/earned leave so that its automatically linked when super admin
// approves that and same goes for sick leave... rename it with sick
// leave" — renamed from "Vacation"/"Sicktime" so an approved annual/sick
// leave_requests row (see LEAVE_TYPE_TIMESHEET_CATEGORY in leavePolicy.ts)
// auto-fills and locks the row under a name that actually matches what
// it now means. supabase_patch_27 migrates historical rows under the old
// strings so they keep showing up here.
// Abeer, 2026-11-29: "in the timesheets move all those which are greyed
// out at bottom so that they are all together" — the freely-editable
// categories come first, in their old relative order; every
// SYSTEM_MANAGED_CATEGORIES row (below) is grouped at the end instead of
// interleaved, since CATEGORIES_FOR_GRID's own order IS the grid's row
// order (see categoryRows in TimesheetGrid.tsx).
// Abeer, 2026-12-01: "arrange these to display on the timesheet in the
// provided sequence from top to bottom" — Special Vacation and Special
// Vacation Banking now sit directly adjacent (Sick Leave moved past both),
// matching the order shown in the screenshot.
export const SPECIAL_CATEGORIES = [
  "Training / Research",
  "Overhead",
  "PTO",
  "PTO BANKING",
  "Statutory holiday",
  "Annual/Earned Leave",
  "Special Vacation",
  "Special Vacation Banking",
  "Sick Leave",
  "Unpaid Leave",
] as const;

export type SpecialCategory = (typeof SPECIAL_CATEGORIES)[number];

/**
 * Abeer, 2026-12-01: "there is always a confusion around understanding
 * special vacation, lets rename it to the provided names" — a pure
 * DISPLAY relabeling. The underlying category string stored in
 * timesheet_entries.category (and compared against everywhere: the
 * leavePolicy mapping, submit-day's hour sum, Reports'/exports'
 * year-to-date figures) stays exactly "Special Vacation"/"Special
 * Vacation Banking" — renaming the stored value would need a data
 * migration and touch every `=== "Special Vacation"` comparison in the
 * codebase for no real benefit. This only changes what the row is
 * LABELED as wherever it's shown to a person.
 */
export const CATEGORY_DISPLAY_LABELS: Record<string, string> = {
  "Special Vacation": "Special Vacation Leave day",
  "Special Vacation Banking": "Special Vacation Work Day",
};

export function categoryDisplayLabel(category: string): string {
  return CATEGORY_DISPLAY_LABELS[category] ?? category;
}

export const CATEGORIES_FOR_GRID = [...SPECIAL_CATEGORIES];

// Abeer, 2026-11-29: "users wont be able to add hours by themselves
// instead when the leave is approved via superadmins then automatically
// it will fill the hours... users cant add hours themselves there from
// there grid", then later the same day: "add an option for leaves like
// if they select 26 january... statutory holiday marked as 7.75... users
// cant fill in these options of statutory holiday as well" — these 5 rows
// are entirely system-managed: the ONLY way a value ever lands in them is
// syncTimesheetForApprovedLeave (see leaveActions.ts), triggered by a
// Super Admin approving the matching leave request (or adding one/a bulk
// Statutory Holiday directly, which is pre-approved the same way). An
// employee can never type into them directly anymore, not just on a date
// an approved request already covers (that was the old, narrower
// locked_by_leave_request_id-only lock) — enforced both client-side
// (TimesheetGrid.tsx) and server-side (timesheetActions.ts).
export const SYSTEM_MANAGED_CATEGORIES = [
  "Statutory holiday",
  "Annual/Earned Leave",
  "Sick Leave",
  "Special Vacation",
  "Special Vacation Banking",
  "Unpaid Leave",
] as const;

/**
 * Abeer, 2026-12-02: "when someone applies for special vacation banking
 * ... the cell blocks with -4 [or -7.75]. So above that, if someone wants
 * to fill the hours ... exclude that [banking hours] from the row column
 * total" — Special Vacation Banking is a NEGATIVE bookkeeping offset (comp
 * time banked for a worked holiday/Saturday), not real hours worked that
 * day. Netting it into a day's total before computing overtime/regular
 * hours silently cancels out genuine project hours (e.g. 4 worked + -4
 * banked = 0, hiding that 4 real hours were logged, or worse, making the
 * overtime split wrong once more than the banked amount is worked). Every
 * day-total used for computeDailyOvertime/computeDailyRegular, the
 * submit-button gate, and the grid's own grand/monthly totals must skip
 * this one category's hours — its own cell still shows the real -4/-7.75
 * value, it's only excluded from the SUM used for those calculations.
 * canSubmitDay's server-side check (timesheetActions.ts) already does
 * this; this constant is the single shared name so every other call site
 * (TimesheetGrid.tsx, reports/page.tsx, reportsExportData.ts) filters the
 * exact same way instead of each hardcoding the string.
 */
export const SPECIAL_VACATION_BANKING_CATEGORY = "Special Vacation Banking";

// Abeer, 2026-11-30: "we want to show those leaves even if they are
// submitted... complete visibility of leaves" — Production Planning
// (getProductionPlanWeek in data.ts) normally drops a day's hours from
// the view the instant it's submitted/locked, same rule for every
// category. These 5 are the exception: they stay visible there even once
// submitted. Deliberately excludes "Statutory holiday" — never named by
// the user, left on the old hide-if-submitted behavior.
export const PRODUCTION_PLAN_ALWAYS_VISIBLE_LEAVE_CATEGORIES = [
  "Annual/Earned Leave",
  "Special Vacation",
  "Sick Leave",
  "Special Vacation Banking",
  "Unpaid Leave",
  "Statutory holiday",
] as const;

export const PROJECT_STATUSES = [
  "active",
  "completed",
  "re-work",
  "archived",
] as const;
export type ProjectStatus = (typeof PROJECT_STATUSES)[number];

// v3.0 (supabase_patch_12) — who may see/select a project on the
// timesheet (projects.visible_user_types). Shared between project
// creation and editing so both pickers always offer the same set.
export const USER_TYPE_OPTIONS = [
  { value: "employee", label: "Employee" },
  { value: "intern", label: "Intern" },
  { value: "consultant", label: "Consultant" },
  { value: "accountant", label: "Accountant" },
  { value: "marketing_bd", label: "Marketing & BD" },
  // 2026-12-03: "Visible To category we need super admin there ... so that
  // only superadmins can see those projects" — not a real UserType (no
  // employee account is ever this), just a Visible-To pick that matches no
  // real session.userType, so checking it alone hides the project from
  // every ordinary account. Admin/Super Admin still see every project
  // regardless of this list (isProjectSelectableBySession bypasses it for
  // them), which is what makes this effectively "Super Admin only."
  { value: "super_admin", label: "Super Admin" },
] as const;
export const ALL_USER_TYPES = USER_TYPE_OPTIONS.map((o) => o.value) as string[];

// Standard weekday minimum hours required before a day can be submitted.
export const STANDARD_DAILY_HOURS = 7.75;

// Abeer, 2026-12-02: "open the november as well completely and till
// december this week then it will be normal from them as well" — Super
// Admins get a one-time exemption from the week-gate (isWeekUnlocked)
// through the end of the current week (Fri 2026-12-04), so November and
// this week are genuinely open/editable for them, not just a fake
// "already submitted" placeholder. From Mon 2026-12-07 the gate applies
// to them exactly like anyone else. Safe to delete once this transition
// period has passed.
export const SUPER_ADMIN_WEEK_GATE_EXEMPT_THROUGH = "2026-12-04";

// Rollout anchor for the "finish last week before starting a new one" gate
// (see isWeekUnlocked in timesheetMath.ts) — deliberately NOT retroactive.
// The gate only ever applies to a week whose PRECEDING week starts on or
// after this date, so weeks already in progress or already open when this
// the week of Nov 9, 2026 remains open; the gate starts for the following
// week, after employees have had the week of Nov 9 to submit.
export const WEEK_GATE_ROLLOUT_DATE = "2026-11-09";

// Abeer, 2026-11-30: "we started this now and all users have note down
// the old dates... to keep it easy just enable that for now later on we
// will revert it back" — temporarily lets an employee's own leave request
// (Annual/Earned Leave, Sick Leave, Unpaid Leave, Special Vacation,
// Special Vacation Banking) pick a start/end date in the past, instead of
// only today-or-later. Flip back to false to restore the old floor —
// single switch, checked in both LeaveClient.tsx (DatePicker minDate) and
// createLeaveRequestAction (leaveActions.ts) so client and server stay in
// sync. Approving/syncing an approved request into the timesheet
// (syncTimesheetForApprovedLeave) is unaffected either way — a backfilled
// day still locks/auto-submits exactly like any other approved leave day.
// Abeer, 2026-12-01: "lock the older dates... no more previous dates
// leaves can be applied" — reverted back to false now that everyone has
// caught up on backdating their old leave.
export const ALLOW_BACKFILLED_LEAVE_REQUEST_DATES = false;
// Standard 5-day week (informational; weekly submission is a legacy/unused
// flow in v1 but kept here for parity).
export const STANDARD_WEEKLY_HOURS = 38.75;

// Hard cap enforced on a single cell's hours for PTO / PTO BANKING — v1
// reverts the value and shows a warning modal above this, never saves it.
export const PTO_SINGLE_DAY_CAP = 3.0;

// v1 only accepts hours in quarter-hour increments (0.25 step) on every
// timesheet cell; anything else is rejected and the cell is cleared.
export const HOURS_STEP = 0.25;

// The structured comment-breakdown categories used in the "Add Comment"
// modal for REAL PROJECT rows (special categories use a plain free-text
// comment instead — see the modal's own category check in v1's
// openCommentModal). Comments for project rows are saved as a JSON string
// of {hours, category, detail?}[] — the sum of these hours becomes the
// grid cell's saved value (matches v1's saveCommentFromModal exactly).
export const COMMENT_CATEGORIES = [
  "Geometry",
  "Thermal Template",
  "HVAC",
  "Simulation & QA/QC",
  "Reporting",
  // Abeer, 2026-11-27: "there would be no BIM Revit and BIM CAD
  // separately... it will handle both Revit and CAD comments. So there
  // would be only single category BIM." Merged here too even though this
  // flat list is only the pre-taxonomy fallback (CommentModal prefers the
  // DB-driven categoryOptions whenever the v3.0 taxonomy is live) — see
  // the same merge in projectCategories.ts for the real, in-use path.
  "BIM",
  "Content Writing",
  "Linkedin marketing",
  "SEO (Search Engine Optimization)",
  "Email marketing",
  "Website",
  "Client Outreach",
  // 2026-12-07: "in the all category options add a category called
  // 'Strategy'" — added here too, even though this flat list is only the
  // pre-taxonomy fallback; see supabase_patch_40 for the real, in-use
  // taxonomy path (the tasks table).
  "Strategy",
  // Abeer, 2026-11-27: "remove the option of other from comments across
  // all project types" — dropped here too, even though this flat list is
  // only the pre-taxonomy fallback; see supabase_patch_25 for the real,
  // in-use taxonomy path (the tasks table).
] as const;

// Abeer, 2026-11-29: "the total is 38.75 not 37.75, like 7.75 X 5 days" —
// Production Planning sheet's "Availability" row is this minus each
// employee's planned Total for the week. Same number as
// STANDARD_WEEKLY_HOURS above; kept as its own named constant since this
// one specifically drives planned-capacity math, not actual logged hours.
export const PRODUCTION_PLAN_WEEKLY_CAPACITY = STANDARD_WEEKLY_HOURS;

// Rows per page for every paginated list in the app (dashboard's project
// table, /projects, the Reports submission log and project totals lists).
// Keeping one shared constant means every list paginates consistently.
export const PAGE_SIZE = 10;

// Employee document portal category labels — keep in sync with the
// DocumentCategory union in types.ts and the CHECK constraint in
// supabase_patch_8_documents.sql.
export const DOCUMENT_CATEGORY_LABELS: Record<string, string> = {
  salary_slip: "Salary Slip",
  offer_letter: "Offer Letter",
  appointment_letter: "Appointment Letter",
  confirmation_letter: "Confirmation Letter",
  increment_letter: "Increment Letter",
  nda: "NDA",
  id_proof: "ID Proof",
  address_proof: "Address Proof",
  bank_document: "Bank Document",
  other: "Other",
};

