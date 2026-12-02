-- Abeer, 2026-12-02: "we need to create a new category for the users or
-- employees who have terminated... so that we can assign those employees
-- that role. So they will be removed from all the lists, but the data
-- will be present there. Timesheets and everything will be there. So just
-- their login would be disabled."
--
-- A separate status column, not a new user_type value — so a terminated
-- person's original Employee/Intern/Consultant/etc. type (and every
-- historical timesheet/report row keyed off their user id) is untouched.
-- Nullable-free, defaults every existing row to 'active'.
ALTER TABLE users
  ADD COLUMN IF NOT EXISTS employment_status text NOT NULL DEFAULT 'active'
  CHECK (employment_status IN ('active', 'terminated'));
