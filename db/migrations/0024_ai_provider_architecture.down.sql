-- Down migration for 0024_ai_provider_architecture.
-- Drops both tables. No data is retained — workspace AI settings revert to
-- defaults (handled in application config) and usage counters are
-- discardable telemetry.

DROP INDEX IF EXISTS ai_provider_usage_workspace_date_idx;
DROP INDEX IF EXISTS ai_provider_usage_workspace_date_provider_uidx;
DROP TABLE IF EXISTS ai_provider_usage;
DROP TABLE IF EXISTS workspace_ai_settings;
