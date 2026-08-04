/* @name FindRawEventByDeliveryId */
-- Looks up a raw event by its platform delivery ID within a workspace.
-- Used by the normalization worker to detect already-normalised events
-- and avoid double-processing on at-least-once delivery (Rules §8.5.2).
--
-- Scoped by workspace_id to prevent cross-workspace access.
-- Does NOT return raw_payload (avoids pulling large JSON into memory).
--
-- Parameters:
--   $1  workspace_id       UUID
--   $2  platform_event_id  TEXT
SELECT
  id,
  workspace_id,
  repository_id,
  integration_id,
  platform,
  event_type,
  platform_event_id,
  received_at
FROM raw_events
WHERE workspace_id      = $1::uuid
  AND platform_event_id = $2::text
ORDER BY received_at DESC
LIMIT 1;
