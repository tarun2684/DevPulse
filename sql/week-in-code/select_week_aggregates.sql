-- Module 9.2: Get dev_weekly_aggregates row for the developer's most recent week.
-- Joins to projects to surface the busiest project name.
-- $1 membership_id UUID
-- $2 workspace_id  UUID
SELECT
  dwa.week_start,
  dwa.commits,
  dwa.busiest_day,
  dwa.busiest_project_id,
  p.name         AS busiest_project_name,
  dwa.streak_count
FROM dev_weekly_aggregates dwa
LEFT JOIN projects p ON p.id = dwa.busiest_project_id
WHERE dwa.membership_id = $1
  AND dwa.workspace_id  = $2
ORDER BY dwa.week_start DESC
LIMIT 1;
