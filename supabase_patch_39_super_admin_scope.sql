-- Adds the "Super Admin" project scope/category (2026-12-03): a second
-- internal, no-client, no-project-number bucket alongside "Marketing & BD",
-- for the Super Admin's own internal timesheet use. No billing-group/task
-- links are added for it on purpose — the app detects this scope by name
-- and shows a plain free-text comment box for these projects instead of
-- the usual fixed task dropdown (see TimesheetGrid.tsx's
-- isFreeTextCommentProject).
INSERT INTO project_scopes (name) VALUES
  ('Super Admin')
ON CONFLICT (name) DO NOTHING;
