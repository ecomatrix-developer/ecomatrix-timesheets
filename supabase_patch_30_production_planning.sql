-- Abeer, 2026-11-29: "it should be like as soon as users fills hour in
-- thier timesheets it should be visible there... that view must be
-- directly connected to the production planning view... make sure its
-- real time connected... but only those which are not submitted only
-- them which are added by users in their grid will be visible here."
--
-- Supersedes the first version of this patch (which stored admin-typed
-- hours in production_plan_entries) — Production Planning is now a
-- LIVE, READ-ONLY view computed straight from timesheet_entries (every
-- employee's own unsubmitted/draft hours for the week), never a
-- separately-edited table. Only one small table remains: which extra
-- project rows an Admin/Super Admin has "pinned" onto a given week's
-- view (so a project shows up even before anyone's logged hours
-- against it yet) — drop the two tables that stored manually-typed data.

DROP TABLE IF EXISTS production_plan_entries;
DROP TABLE IF EXISTS production_plan_rows;
DROP TABLE IF EXISTS production_plan_snapshots;

CREATE TABLE IF NOT EXISTS production_plan_pinned_projects (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  week_start date NOT NULL, -- the Monday this pin applies to
  project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  sort_order integer NOT NULL DEFAULT 0,
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (week_start, project_id)
);

CREATE INDEX IF NOT EXISTS idx_production_plan_pinned_week ON production_plan_pinned_projects (week_start);
