/* @name CountConsentResendsToday */
-- Counts how many consent invitation resends have been issued for a specific
-- membership today (UTC calendar day).  Used for rate-limiting resends to
-- RESEND_DAILY_LIMIT per membership per day (Module 11.3).
--
-- Parameters:
--   $1  workspace_id   UUID
--   $2  membership_id  TEXT  (target_id is stored as TEXT in audit_log)

SELECT COUNT(*)::text AS cnt
FROM audit_log
WHERE workspace_id  = $1::uuid
  AND target_type   = 'membership'
  AND target_id     = $2::text
  AND action_type   = 'consent.invitation_resent'
  AND created_at   >= date_trunc('day', now() AT TIME ZONE 'UTC');
