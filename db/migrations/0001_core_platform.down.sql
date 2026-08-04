-- =============================================================================
-- 0001_core_platform.down.sql
-- Reverses 0001_core_platform.up.sql in dependency order (children first).
-- WARNING: this drops all user, session, consent, and audit data.
-- Only run in non-production environments or during a controlled wipe.
-- =============================================================================

DROP TABLE IF EXISTS audit_log      CASCADE;
DROP TABLE IF EXISTS consent_states CASCADE;
DROP TABLE IF EXISTS memberships    CASCADE;
DROP TABLE IF EXISTS magic_links    CASCADE;
DROP TABLE IF EXISTS sessions       CASCADE;
DROP TABLE IF EXISTS password_history CASCADE;
DROP TABLE IF EXISTS users          CASCADE;

DROP EXTENSION IF EXISTS citext;
