-- upsert_score_weights.sql
-- Inserts or replaces all five sub-score weights atomically.
-- Application layer MUST validate SUM = 1.0 ± 0.001 BEFORE calling this
-- (floating-point CHECK on five REAL columns is unreliable in Postgres).
-- Called inside a transaction with an audit_log INSERT (Rules §4.7.1).
--
-- Parameters:
--   $1  workspace_id            uuid
--   $2  consistency_w           real
--   $3  depth_w                 real
--   $4  message_quality_w       real
--   $5  review_participation_w  real
--   $6  spread_w                real

INSERT INTO score_weights (
  workspace_id,
  consistency_w,
  depth_w,
  message_quality_w,
  review_participation_w,
  spread_w
) VALUES (
  $1::uuid, $2::real, $3::real, $4::real, $5::real, $6::real
)
ON CONFLICT (workspace_id) DO UPDATE SET
  consistency_w          = EXCLUDED.consistency_w,
  depth_w                = EXCLUDED.depth_w,
  message_quality_w      = EXCLUDED.message_quality_w,
  review_participation_w = EXCLUDED.review_participation_w,
  spread_w               = EXCLUDED.spread_w,
  updated_at             = now()
RETURNING
  workspace_id,
  consistency_w,
  depth_w,
  message_quality_w,
  review_participation_w,
  spread_w,
  updated_at;
