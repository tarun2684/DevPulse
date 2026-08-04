-- select_report_deliveries.sql
-- Module 13.1 — Report History: per-recipient delivery summary for detail endpoint.
--
-- Returns all delivery rows for one report, ordered by created_at ASC
-- (chronological delivery attempt order). Joins users to denormalize
-- recipient_name for display — subject to workspace pseudonymise_names which
-- is applied at the SERVICE layer before the response is built (not here).
--
-- Parameters:
--   $1  report_id   UUID   NOT NULL

SELECT
  rd.id,
  rd.recipient_user_id,
  u.full_name    AS recipient_name,
  rd.channel,
  rd.status,
  rd.error_detail,
  rd.attempted_at,
  rd.delivered_at,
  rd.created_at
FROM report_deliveries rd
JOIN users u ON u.id = rd.recipient_user_id
WHERE rd.report_id = $1::uuid
ORDER BY rd.created_at ASC
