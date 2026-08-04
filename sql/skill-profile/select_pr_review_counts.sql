-- Module 9.6 worker: Count PRs authored vs PRs reviewed by this developer
-- over the last 90 days.
-- $1 membership_id UUID
-- $2 workspace_id  UUID
-- $3 since_date    DATE  (90 days ago, supplied by worker)
SELECT
  COUNT(*) FILTER (WHERE ne.event_type = 'pr_opened'   AND ne.membership_id = $1) AS prs_authored,
  COUNT(*) FILTER (WHERE ne.event_type = 'pr_reviewed' AND ne.membership_id = $1) AS prs_reviewed
FROM normalized_events ne
WHERE ne.workspace_id = $2
  AND ne.occurred_at >= $3::timestamptz
  AND ne.event_type  IN ('pr_opened', 'pr_reviewed')
  AND ne.membership_id = $1;
