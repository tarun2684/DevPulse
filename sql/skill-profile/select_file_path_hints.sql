-- Module 9.6 worker: Collect a sample of distinct file paths touched by this
-- developer over the last 90 days.  Used to classify skill dimensions by path
-- (test/, docs/, src/, etc.) without storing source content (Rules §5.7).
-- Returns up to 200 distinct paths — enough for pattern classification.
-- $1 membership_id UUID
-- $2 workspace_id  UUID
-- $3 since_date    DATE  (90 days ago, supplied by worker)
SELECT DISTINCT
  fp.file_path
FROM normalized_events ne
JOIN commits           c  ON c.normalized_event_id = ne.id
JOIN commit_file_paths fp ON fp.commit_id          = c.id
WHERE ne.membership_id = $1
  AND ne.workspace_id  = $2
  AND ne.occurred_at  >= $3::timestamptz
LIMIT 200;
