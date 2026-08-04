-- upsert_heatmap_cache.sql
--
-- Write-through warm-path cache for the 90-day activity heatmap
-- (activity_heatmap_cache, created in migration 0051).
--
-- Called by PersonalDashboardService after computing a fresh heatmap to
-- warm the cache for subsequent requests on the same calendar day.
--
-- expires_at is set by the caller as now() + '1 hour' so the cache TTL
-- is controlled in application code, not hardcoded in SQL.
--
-- Parameters:
--   $1 :: uuid        — membership_id
--   $2 :: uuid        — workspace_id
--   $3 :: date        — as_of_date (workspace-local today)
--   $4 :: jsonb       — cache_payload (90-element JSON array)
--   $5 :: timestamptz — expires_at (now() + 1 hour, set by service)
--
-- Rules §5.2.1  — positional bindings.
-- Rules §5.2.5  — INSERT ... ON CONFLICT (UPSERT) avoids SELECT-then-INSERT race.

INSERT INTO activity_heatmap_cache
  (membership_id, workspace_id, as_of_date, cache_payload, expires_at, updated_at)
VALUES
  ($1::uuid, $2::uuid, $3::date, $4::jsonb, $5::timestamptz, now())
ON CONFLICT (membership_id, as_of_date) DO UPDATE
  SET cache_payload = EXCLUDED.cache_payload,
      expires_at    = EXCLUDED.expires_at,
      updated_at    = now()
