-- Leave Portal v3: comp-off (Special Vacation banking/usage) leave types,
-- auto-converting exhausted Sick/Annual balances to Unpaid, and syncing an
-- approved leave_requests row into the matching (renamed) timesheet_entries
-- category row, locked so the employee can't overwrite it.
--
-- Run this once, after supabase_patch_26_admin_added_leave.sql.

-- 1. Two new leave_requests.leave_type values: banking a worked
--    holiday/Saturday ("special_vacation_banking") and using a previously
--    banked day as leave ("special_vacation").
ALTER TABLE leave_requests DROP CONSTRAINT IF EXISTS leave_requests_leave_type_check;
ALTER TABLE leave_requests ADD CONSTRAINT leave_requests_leave_type_check
  CHECK (leave_type IN ('sick', 'casual', 'annual', 'unpaid', 'other', 'special_vacation_banking', 'special_vacation'));

-- 2. Marks a row the system flipped from sick/annual to unpaid because the
--    employee's balance for that period was already exhausted, so the UI
--    can label it distinctly from a leave the employee deliberately
--    requested as unpaid.
ALTER TABLE leave_requests ADD COLUMN IF NOT EXISTS auto_converted_to_unpaid boolean NOT NULL DEFAULT false;

-- 3. Per-cell lock, independent of submitted_days (which locks an entire
--    day across every row). Only the one category row for an approved
--    leave date gets locked; project-hour rows on that same date, and
--    every other category row, stay editable.
ALTER TABLE timesheet_entries ADD COLUMN IF NOT EXISTS locked_by_leave_request_id uuid REFERENCES leave_requests(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_timesheet_entries_locked_by_leave_request
  ON timesheet_entries (locked_by_leave_request_id)
  WHERE locked_by_leave_request_id IS NOT NULL;

-- 4. Category rename — "Vacation" -> "Annual/Earned Leave", "Sicktime" ->
--    "Sick Leave" (see SPECIAL_CATEGORIES in constants.ts). Without this,
--    historical rows under the old string would stop matching any row in
--    the grid (CATEGORIES_FOR_GRID) and silently disappear.
--
--    timesheet_entries.category turned out to already have a CHECK
--    constraint (timesheet_entries_category_check) predating this repo's
--    migration files entirely — created directly in Supabase, not through
--    any committed patch, which is why it wasn't caught until this ran.
--    It has to be dropped before the rename UPDATEs below (the new names
--    aren't in its old allow-list yet) and re-added after. Re-added as
--    NOT VALID — i.e. enforced for every new/updated row from now on, but
--    without re-validating every pre-existing row — since the exact
--    original allow-list is unknown and some untouched historical row
--    could plausibly carry a value outside SPECIAL_CATEGORIES (there's no
--    migration record of what that constraint originally allowed).
ALTER TABLE timesheet_entries DROP CONSTRAINT IF EXISTS timesheet_entries_category_check;

UPDATE timesheet_entries SET category = 'Annual/Earned Leave' WHERE category = 'Vacation';
UPDATE timesheet_entries SET category = 'Sick Leave' WHERE category = 'Sicktime';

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
    'Overtime Logged' -- legacy value some code still defensively filters for; kept allowed, just in case
  )) NOT VALID;
