-- select_reports_list.sql
-- Module 13.1 — Report History: paginated list with delivery aggregates.
--
-- Returns reports for a workspace ordered by period_date DESC with
-- optional filters and cursor-based pagination. Enforces:
--   - retention_cutoff: reports older than workspace.retention_months are excluded
--   - status != 'deleted': soft-deleted reports are never shown
--   - all other filters are optional (nullable params fall through)
--
-- Parameters:
--   $1  workspace_id        UUID       NOT NULL
--   $2  type_filter         TEXT       NULL = both 'daily' and 'weekly'
--   $3  from_period_date    DATE       NULL = no lower bound
--   $4  to_period_date      DATE       NULL = no upper bound
--   $5  cursor_period_date  DATE       NULL = no cursor (first page)
--                                      rows with period_date < cursor are returned
--   $6  status_filter       TEXT       NULL = all statuses (except 'deleted')
--   $7  retention_cutoff    DATE       NOT NULL — caller computes:
--                                        (now() - (retention_months * INTERVAL '1 month'))::date
--   $8  page_size           INTEGER    NOT NULL — capped to 100 by caller
--
-- delivery_count:         total delivery rows for the report (all statuses)
-- delivery_failure_count: delivery rows with status IN ('failed','bounced')

SELECT
  r.id,
  r.workspace_id,
  r.type,
  r.period_date::text,
  r.status,
  r.error,
  r.retry_count,
  r.generated_at,
  r.created_at,
  r.updated_at,
  r.metadata,
  r.covered_dates::text[],
  r.skip_reason,
  r.artifact_url,
  COUNT(rd.id)::int                                                   AS delivery_count,
  COUNT(rd.id) FILTER (WHERE rd.status IN ('failed', 'bounced'))::int AS delivery_failure_count
FROM reports r
LEFT JOIN report_deliveries rd ON rd.report_id = r.id
WHERE r.workspace_id = $1::uuid
  AND r.status      != 'deleted'
  AND r.period_date >= $7::date
  AND ($2::text IS NULL OR r.type        = $2::text)
  AND ($3::date IS NULL OR r.period_date >= $3::date)
  AND ($4::date IS NULL OR r.period_date <= $4::date)
  AND ($5::date IS NULL OR r.period_date <  $5::date)
  AND ($6::text IS NULL OR r.status      = $6::text)
GROUP BY r.id
ORDER BY r.period_date DESC
LIMIT LEAST($8::integer, 100)
