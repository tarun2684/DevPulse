/* @name UpdateWorkspace */
-- Full-field UPDATE for workspace settings.
-- The service layer fetches the current row, merges the partial PATCH body,
-- and calls this with a complete set of values — avoiding CASE/COALESCE
-- complexity while supporting explicit NULL (e.g. clearing industry_tag).
--
-- Updating slug is intentionally excluded: slugs are immutable after creation.
--
-- Parameters:
--   $1   workspace_id       UUID
--   $2   name               TEXT
--   $3   timezone           TEXT
--   $4   industry_tag       TEXT | NULL
--   $5   retention_months   SMALLINT
--   $6   working_days       SMALLINT[]
--   $7   daily_report_time  TEXT  (HH:MM, cast to TIME)
--   $8   weekly_digest_day  SMALLINT
--   $9   report_channels    TEXT[]
--   $10  weekend_skip       BOOLEAN
--   $11  pseudonymise       BOOLEAN
UPDATE workspaces
SET
  name              = $2::text,
  timezone          = $3::text,
  industry_tag      = $4::text,
  retention_months  = $5::smallint,
  working_days      = $6::smallint[],
  daily_report_time = $7::time,
  weekly_digest_day = $8::smallint,
  report_channels   = $9::text[],
  weekend_skip      = $10::boolean,
  pseudonymise      = $11::boolean,
  updated_at        = now()
WHERE id         = $1::uuid
  AND deleted_at IS NULL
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
