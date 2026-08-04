-- Cursor-based paginated list of notifications for one user in one workspace.
-- Rules §5.3.2 — ORDER BY columns come from a whitelisted set (only created_at DESC here).
-- Rules §8.1.4 — cursor pagination; max page size enforced at service layer (100).
--
-- $1::uuid   = user_id
-- $2::uuid   = workspace_id
-- $3::text   = type filter (NULL = all types)
-- $4::boolean = read filter (NULL = all)
-- $5::timestamptz = cursor: created_at of the last row seen (NULL = first page)
-- $6::uuid   = cursor: id of the last row seen (NULL = first page, tiebreak)
-- $7::int    = page size limit (service caps at 100)

SELECT
  id,
  workspace_id,
  user_id,
  type,
  channel,
  payload,
  source_anomaly_id::text  AS source_anomaly_id,
  source_kudos_id::text    AS source_kudos_id,
  source_report_id::text   AS source_report_id,
  source_insight_id::text  AS source_insight_id,
  expires_at,
  read,
  delivered_at,
  created_at
FROM notifications
WHERE user_id      = $1::uuid
  AND workspace_id = $2::uuid
  AND ($3::text   IS NULL OR type = $3::text)
  AND ($4::boolean IS NULL OR read = $4::boolean)
  -- Cursor: (created_at, id) tiebreak for stable pagination.
  AND (
    $5::timestamptz IS NULL
    OR created_at < $5::timestamptz
    OR (created_at = $5::timestamptz AND id < $6::uuid)
  )
ORDER BY created_at DESC, id DESC
LIMIT $7::int;
