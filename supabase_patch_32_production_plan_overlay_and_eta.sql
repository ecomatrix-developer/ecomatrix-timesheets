-- Abeer, 2026-11-30: "make all the fields editable... training research,
-- overhead, pto banking to be editable fields... add project ETA" —
-- generalizes the Production Planning overlay table (patch_31) from
-- "project rows only, only when the employee has no live data yet" to
-- "any row (project OR category), admin override always wins, never
-- touches the employee's own real timesheet_entries" — and adds a new
-- per-week-per-project ETA table.

-- 1. Generalize production_plan_manual_hours to also cover category rows
--    (Training / Research, Overhead, PTO, PTO BANKING).
ALTER TABLE production_plan_manual_hours
  ALTER COLUMN project_id DROP NOT NULL,
  ADD COLUMN IF NOT EXISTS category text;

ALTER TABLE production_plan_manual_hours
  ADD CONSTRAINT production_plan_manual_hours_row_chk
  CHECK (
    (project_id IS NOT NULL AND category IS NULL)
    OR (project_id IS NULL AND category IS NOT NULL)
  );

-- Drop the old project-only uniqueness constraint (Postgres's default
-- auto-generated name for `UNIQUE (week_start, project_id, employee_id)`
-- from patch_31's CREATE TABLE).
ALTER TABLE production_plan_manual_hours
  DROP CONSTRAINT IF EXISTS production_plan_manual_hours_week_start_project_id_employee_id_key;

-- Replace it with one that covers both row types correctly. Not a plain
-- compound UNIQUE constraint on (week_start, project_id, category,
-- employee_id) — Postgres treats any NULL as distinct from every other
-- NULL for uniqueness purposes, so that would silently let duplicate
-- category rows (where project_id is always NULL) through.
CREATE UNIQUE INDEX IF NOT EXISTS idx_production_plan_manual_hours_row_key
  ON production_plan_manual_hours (week_start, employee_id, COALESCE(project_id::text, 'c:' || category));

-- 2. Per-week, per-project estimated delivery date — NOT a permanent
--    property of the project itself (confirmed with the user: "we just
--    want to add in that particular project so it will be for that week
--    itself and nowhere else").
CREATE TABLE IF NOT EXISTS production_plan_project_eta (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  week_start date NOT NULL,
  project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  eta_date date,
  updated_by uuid REFERENCES users(id),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (week_start, project_id)
);

CREATE INDEX IF NOT EXISTS idx_production_plan_project_eta_week ON production_plan_project_eta (week_start);
