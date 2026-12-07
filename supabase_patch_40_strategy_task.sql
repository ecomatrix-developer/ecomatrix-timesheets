-- 2026-12-07: "in the all category options add a category called
-- 'Strategy'" — adds one more task under the existing 'Marketing & BD'
-- billing group (see supabase_patch_9_projects_and_taxonomy.sql for the
-- original seed), so it shows up as a comment-category option for every
-- Marketing & BD project's timesheet comment dropdown. Safe to re-run
-- (ON CONFLICT DO NOTHING on the existing UNIQUE (billing_group_id, name)).
INSERT INTO tasks (name, billing_group_id)
SELECT 'Strategy', g.id FROM billing_groups g WHERE g.name = 'Marketing & BD'
ON CONFLICT DO NOTHING;

-- Verify afterward:
-- select t.name, g.name as billing_group, t.active from tasks t join billing_groups g on g.id = t.billing_group_id where g.name = 'Marketing & BD' order by t.name;
