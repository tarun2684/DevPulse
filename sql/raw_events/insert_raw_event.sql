/* @name InsertRawEvent */
-- Inserts a stripped webhook payload into the raw_events partitioned table.
-- PostgreSQL routes the row to the correct monthly partition automatically
-- based on received_at (partition key).
--
-- IMPORTANT: raw_payload MUST be stripped of source code content by the caller
-- (payload-stripper.ts) BEFORE this query is called (Rules §5.7.2).
-- An assertion test verifies no diff/patch fields survive to this point.
--
-- Idempotency: this query does NOT deduplicate by platform_event_id.
-- Deduplication is handled by the normalization worker (2.5) when writing
-- to normalized_events.  Raw events are stored once per delivery.
--
-- Parameters:
--   $1  workspace_id       UUID
--   $2  repository_id      UUID | NULL
--   $3  integration_id     UUID
--   $4  platform           TEXT  ('github' | 'gitlab')
--   $5  event_type         TEXT  (closed set enforced by CHECK constraint)
--   $6  platform_event_id  TEXT  (platform delivery ID)
--   $7  raw_payload        JSONB (source-code-stripped payload)
--   $8  received_at        TIMESTAMPTZ | NULL  (defaults to now())
INSERT INTO raw_events (
  workspace_id,
  repository_id,
  integration_id,
  platform,
  event_type,
  platform_event_id,
  raw_payload,
  received_at
)
VALUES (
  $1::uuid,
  $2::uuid,
  $3::uuid,
  $4::text,
  $5::text,
  $6::text,
  $7::jsonb,
  COALESCE($8::timestamptz, now())
)
RETURNING id, workspace_id, repository_id, integration_id, platform,
          event_type, platform_event_id, received_at;
