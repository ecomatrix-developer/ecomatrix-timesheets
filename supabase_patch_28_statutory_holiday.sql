-- Abeer, 2026-11-29: "add an option for leaves like if they select 26
-- january and then option to select the emp from the list give an option
-- for select all... satutory holiday marked as 7.75... users cant fill in
-- these options of statutory holiday as well it will via admin."
--
-- Adds a new leave_requests.leave_type, "statutory_holiday", used ONLY by
-- the new bulk Statutory Holiday tool (addStatutoryHolidayForEmployeesAction
-- in leaveActions.ts) — one pre-approved, added_by_admin row per selected
-- employee, synced into their timesheet's "Statutory holiday" row exactly
-- like every other system-managed category (see LEAVE_TYPE_TIMESHEET_CATEGORY
-- in leavePolicy.ts and SYSTEM_MANAGED_CATEGORIES in constants.ts).
--
-- Run this once, after supabase_patch_27_comp_off_and_leave_timesheet_sync.sql.

ALTER TABLE leave_requests DROP CONSTRAINT IF EXISTS leave_requests_leave_type_check;
ALTER TABLE leave_requests ADD CONSTRAINT leave_requests_leave_type_check
  CHECK (leave_type IN (
    'sick', 'casual', 'annual', 'unpaid', 'other',
    'special_vacation_banking', 'special_vacation',
    'statutory_holiday'
  ));
