/* @name InsertWorkspace */
-- Inserts a new workspace row.
-- The slug MUST be pre-validated for uniqueness by the application before this
-- call (use check_slug_exists.sql).  The INSERT will fail with a unique
-- violation if a race condition produces a duplicate; the service retries with
-- a new suffix in that case.
--
-- Called inside the workspace-creation transaction alongside:
--   INSERT memberships, INSERT consent_states, INSERT audit_log
--
-- Parameters:
--   $1  slug             TEXT
--   $2  name             TEXT
--   $3  timezone         TEXT   (IANA, e.g. 'Asia/Calcutta')
--   $4  industry_tag     TEXT | NULL
INSERT INTO workspaces (
  slug,
  name,
  timezone,
  industry_tag
)
VALUES (
  $1::text,
  $2::text,
  $3::text,
  $4::text
)
RETURNING
  id,
  slug,
  name,
  timezone,
  industry_tag,
  logo_url,
  logo_storage_key,
  retention_months,
  working_days,
  daily_report_time,
  weekly_digest_day,
  report_channels,
  weekend_skip,
  pseudonymise,
  deleted_at,
  created_at,
  updated_at;
