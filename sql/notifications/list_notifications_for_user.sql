-- User-scoped paginated notification list (Module 10.4 — notification centre).
-- Returns notifications across ALL workspaces for the given user, sorted
-- created_at DESC with (created_at, id) tiebreak for stable cursor pagination.
--
-- Filters are optional — NULL means "no filter applied".
-- $1  user_id        uuid
-- $2  type_filter    text      (NULL = all types)
-- $3  read_filter    boolean   (NULL = both)
-- $4  from_date      timestamptz (NULL = no lower bound)
-- $5  to_date        timestamptz (NULL = no upper bound)
-- $6  cursor_at      timestamptz (NULL = first page)
-- $7  cursor_id      uuid        (NULL = first page; must match $6)
-- $8  lim            int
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
  read_at,
  delivered_at,
  created_at
FROM notifications
WHERE user_id = $1::uuid
  AND ($2::text        IS NULL OR type         = $2::text)
  AND ($3::boolean     IS NULL OR read         = $3::boolean)
  AND ($4::timestamptz IS NULL OR created_at  >= $4::timestamptz)
  AND ($5::timestamptz IS NULL OR created_at  <= $5::timestamptz)
  AND (
    $6::timestamptz IS NULL
    OR created_at < $6::timestamptz
    OR (created_at = $6::timestamptz AND id < $7::uuid)
  )
ORDER BY created_at DESC, id DESC
LIMIT $8::int;
