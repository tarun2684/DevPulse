-- =============================================================================
-- 0004_admin_profile.up.sql
-- PRD Module 1.2 — Admin Profile Setup
--
-- Adds profile-specific columns to the users table that were not required
-- by the core auth schema (0001) but are captured during admin onboarding:
--
--   role_label          — free-text job title / role description, e.g.
--                         "Engineering Manager", "Lead Developer".
--                         Distinct from the system role (admin/manager/developer).
--   notification_prefs  — JSONB capturing the user's preferred delivery channels,
--                         quiet-hour window, and notification frequency.
--                         Seeded with sensible defaults; Module 10 builds a
--                         per-type preference table on top of this.
--
-- Depends on: 0001_core_platform.up.sql
-- Down: 0004_admin_profile.down.sql
-- =============================================================================

-- Free-text job title entered during profile setup (PRD §1.2).
-- NULL is valid — role_label is optional at registration.
ALTER TABLE users
  ADD COLUMN role_label TEXT;

-- Baseline notification preferences (PRD §1.2).
-- Schema:
--   {
--     "channels":           ["email","in_app"],   -- subset: "email", "in_app"
--     "quiet_hours_enabled": false,               -- suppress non-critical outside hours
--     "quiet_hours_start":   null,               -- HH:MM | null
--     "quiet_hours_end":     null,               -- HH:MM | null
--     "frequency":           "immediate"          -- "immediate" | "batched"
--   }
-- The CHECK constraint validates the JSONB keys to prevent schema drift.
-- Application-level Zod validation runs first; this is the DB safety net.
ALTER TABLE users
  ADD COLUMN notification_prefs JSONB NOT NULL
    DEFAULT '{"channels":["email","in_app"],"quiet_hours_enabled":false,"quiet_hours_start":null,"quiet_hours_end":null,"frequency":"immediate"}'
    CHECK (
      notification_prefs ? 'channels'
      AND notification_prefs ? 'quiet_hours_enabled'
      AND notification_prefs ? 'frequency'
    );
