-- =============================================================================
-- 0012_webhooks.down.sql
-- Reverses 0012_webhooks.up.sql.
-- WARNING: destroys all webhook registration and failure history.
-- CASCADE on webhooks drops the unique index automatically.
-- =============================================================================

DROP TABLE IF EXISTS webhook_failures  CASCADE;
DROP TABLE IF EXISTS webhooks          CASCADE;
