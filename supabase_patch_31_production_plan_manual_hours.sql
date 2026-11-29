-- Abeer, 2026-11-29: "when that project is added, superadmins and admins
-- can add the hours as well to the emp so make that enable" — once a
-- project row is pinned onto a week's sheet, an Admin/Super Admin can
-- type a planned-hours projection per employee directly, before that
-- employee has logged any real (live) timesheet draft for it. Purely a
-- placeholder/plan: getProductionPlanWeek (data.ts) only ever shows this
-- for a cell that has NO live unsubmitted timesheet hours yet — the
-- moment the employee logs real hours themselves, their live number
-- takes over display automatically.

CREATE TABLE IF NOT EXISTS production_plan_manual_hours (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  week_start date NOT NULL,
  project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  employee_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  hours numeric(6,2) NOT NULL DEFAULT 0,
  updated_by uuid REFERENCES users(id),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (week_start, project_id, employee_id)
);

CREATE INDEX IF NOT EXISTS idx_production_plan_manual_hours_week ON production_plan_manual_hours (week_start);
