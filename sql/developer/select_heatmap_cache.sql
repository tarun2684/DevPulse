-- select_heatmap_cache.sql
--
-- Warm-path cache read for the 90-day activity heatmap.
-- Returns NULL (no row) on cache-miss or when the row is expired.
-- The controller checks expires_at > now() via this WHERE clause
-- so an expired row never reaches the application.
--
-- Parameters:
--   $1 :: uuid — membership_id
--   $2 :: date — as_of_date (workspace-local today)
--
-- Rules §5.2.1 — positional bindings only.

SELECT cache_payload
FROM activity_heatmap_cache
WHERE membership_id = $1::uuid
  AND as_of_date    = $2::date
  AND expires_at    > now()
