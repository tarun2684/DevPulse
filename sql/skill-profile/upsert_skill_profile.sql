-- Module 9.6: Upsert the skill profile computed by the worker.
-- Overwrites current dimensions and computed_at.
-- Appends a new history snapshot; the worker passes the already-trimmed
-- history array (capped at 26 entries) as $3.
-- $1 membership_id UUID
-- $2 workspace_id  UUID
-- $3 dimensions    JSONB   e.g. '{"Frontend":72,"Backend":55,...}'
-- $4 history       JSONB   trimmed history array
-- $5 computed_at   TIMESTAMPTZ
INSERT INTO skill_profiles (
  membership_id,
  workspace_id,
  dimensions,
  history,
  computed_at,
  created_at,
  updated_at
)
VALUES ($1, $2, $3, $4, $5, now(), now())
ON CONFLICT (membership_id) DO UPDATE
  SET dimensions   = EXCLUDED.dimensions,
      history      = EXCLUDED.history,
      computed_at  = EXCLUDED.computed_at,
      updated_at   = now()
RETURNING
  membership_id,
  workspace_id,
  dimensions,
  history,
  shared_with_manager,
  computed_at,
  created_at,
  updated_at;
