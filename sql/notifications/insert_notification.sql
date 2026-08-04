-- Insert one (user, channel) delivery row.
-- Called by NotificationsRepository.insertDelivered() for all notification types.
-- payload must be post-consent-projection (Rules §4.3 — never raw subject data).
-- Returns the full inserted row so the caller has the generated id and created_at.

INSERT INTO notifications (
  workspace_id,
  user_id,
  type,
  channel,
  payload,
  source_anomaly_id,
  source_kudos_id,
  source_report_id,
  source_insight_id,
  expires_at,
  delivered_at
)
VALUES (
  $1::uuid,   -- workspace_id
  $2::uuid,   -- user_id
  $3::text,   -- type  (validated against NotificationType registry at service layer)
  $4::text,   -- channel: 'email' | 'in_app'
  $5::jsonb,  -- payload (post-consent-projection)
  $6::uuid,   -- source_anomaly_id  (nullable)
  $7::uuid,   -- source_kudos_id    (nullable)
  $8::uuid,   -- source_report_id   (nullable)
  $9::uuid,   -- source_insight_id  (nullable — no FK, polymorphic)
  $10::timestamptz, -- expires_at   (nullable)
  now()
)
RETURNING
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
  created_at;
