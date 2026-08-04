-- Module 15.2 — Collaboration Graph: idempotent upsert of one edge row.
--
-- ON CONFLICT (workspace_id, period_start, reviewer_membership_id,
--   author_membership_id) DO UPDATE refreshes review_count,
--   avg_review_response_seconds, and computed_at on replay.
--
-- Parameters:
--   $1 uuid     workspace_id
--   $2 date     period_start
--   $3 uuid     reviewer_membership_id
--   $4 uuid     author_membership_id
--   $5 integer  review_count
--   $6 integer  avg_review_response_seconds  (nullable)

INSERT INTO collaboration_edges (
  workspace_id,
  period_start,
  reviewer_membership_id,
  author_membership_id,
  review_count,
  avg_review_response_seconds,
  computed_at
)
VALUES (
  $1::uuid,
  $2::date,
  $3::uuid,
  $4::uuid,
  $5::integer,
  $6::integer,
  now()
)
ON CONFLICT (workspace_id, period_start, reviewer_membership_id, author_membership_id)
DO UPDATE SET
  review_count                 = EXCLUDED.review_count,
  avg_review_response_seconds  = EXCLUDED.avg_review_response_seconds,
  computed_at                  = now();
