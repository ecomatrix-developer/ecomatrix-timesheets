-- Abeer, 2026-12-02: "the leaves when applied from the superadmins to the
-- particular users, its not reflecting in the emp view... that calendar
-- leaves assign is not working... add multiple calendar so that a
-- particular user can be assigned different set of leaves for different
-- period."
--
-- Root cause: leave_balances had a UNIQUE constraint on
-- (employee_id, financial_year) — supabase_patch_22_leave_balances_and_half_day.sql
-- — but financial_year is derived purely from the YEAR of period_start
-- (see financialYearLabelForPeriodStart in lib/leavePolicy.ts), not the
-- exact dates. So assigning a SECOND period to the same employee starting
-- in the SAME calendar year (e.g. Jan-Jul 2026, then Aug-Dec 2026)
-- collided on that constraint and silently OVERWROTE the first period
-- instead of creating a second one — exactly the "multiple calendar"
-- feature failing, and exactly why an assignment could vanish from the
-- employee's own view (upsertLeaveBalanceAction's onConflict matched the
-- wrong, already-superseded row).
--
-- Fix: uniqueness moves to the actual period dates. Two assignments for
-- the exact same employee+period still upsert cleanly (editing an
-- existing period); any two genuinely different periods — even ones that
-- start in the same calendar year — now coexist as separate rows, which
-- is exactly what "multiple calendars" needs. getLeaveBalanceForEmployee
-- (data.ts) already resolves whichever row's [period_start, period_end]
-- covers the date being queried, so no read-side change is needed.
ALTER TABLE leave_balances DROP CONSTRAINT IF EXISTS leave_balances_employee_year_unique;
ALTER TABLE leave_balances
  ADD CONSTRAINT leave_balances_employee_period_unique UNIQUE (employee_id, period_start, period_end);

-- Verify afterward:
-- select conname from pg_constraint where conrelid = 'leave_balances'::regclass;
