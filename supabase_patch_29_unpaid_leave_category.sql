-- Abeer, 2026-11-29: "add one more category as in the timesheets of
-- unpaid leaves so that whenever its requested from there and approved
-- then it will show there" — "Unpaid Leave" joins the other system-
-- managed categories (see LEAVE_TYPE_TIMESHEET_CATEGORY in
-- leavePolicy.ts, SYSTEM_MANAGED_CATEGORIES in constants.ts). Needs the
-- same timesheet_entries.category allow-list update supabase_patch_27
-- made for the other renamed/new categories.
--
-- Run this once, after supabase_patch_28_statutory_holiday.sql.

ALTER TABLE timesheet_entries DROP CONSTRAINT IF EXISTS timesheet_entries_category_check;
ALTER TABLE timesheet_entries ADD CONSTRAINT timesheet_entries_category_check
  CHECK (category IS NULL OR category IN (
    'Statutory holiday',
    'Annual/Earned Leave',
    'Special Vacation',
    'Sick Leave',
    'Training / Research',
    'Overhead',
    'PTO',
    'PTO BANKING',
    'Special Vacation Banking',
    'Unpaid Leave',
    'Overtime Logged' -- legacy value some code still defensively filters for; kept allowed, just in case
  )) NOT VALID;
