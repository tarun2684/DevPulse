-- =============================================================================
-- 0036_weekly_digest.up.sql
-- PRD Module 6 — Weekly Narrative and Digest
--
-- This migration adds the database support for the weekly digest pipeline.
-- The weekly digest reuses the existing `reports` and `report_sections` tables
-- (both already accept type='weekly' in their CHECK constraints — migration
-- 0033) and `report_runs` (PRIMARY KEY covers weekly rows too).
--
-- What this migration adds:
--
--   1. Extend report_sections.section_key CHECK to include weekly section keys.
--      The daily keys remain valid; this is an additive change only (expand,
--      Rules §6.4).
--
--   2. weekly_narrative_cache — per-developer per-week narrative storage.
--      Narratives are expensive LLM calls; caching them:
--        a) makes report re-renders (admin regenerate) idempotent without
--           re-billing the LLM,
--        b) lets the developer personal view (Module 9.2 "My Week in Code")
--           read the narrative without re-generating it,
--        c) stores the raw NarrativeResult so the manager view can gate on
--           ai_narrative_consent without a second LLM call.
--      Each row is keyed (workspace_id, membership_id, week_start) — UNIQUE.
--      Rows are upserted on each generation run; the previous value is
--      overwritten only if a fresh narrative was successfully generated.
--
-- Section key reference (weekly digest report_sections rows):
--   weekly_team_summary    — team velocity / PR health / bus factor (all plans)
--   weekly_per_member      — per-developer metrics card (Starter+, consent-gated)
--   weekly_aggregate       — rollup row for non-consented developers (all plans)
--   weekly_highlight       — top contributor / most improved (Growth, consent-gated)
--   weekly_heartbeat       — team heartbeat: sync vs parallel, kudos (all plans)
--
-- Depends on: 0033_daily_reports.up.sql
-- Down: 0036_weekly_digest.down.sql
-- =============================================================================

-- ---------------------------------------------------------------------------
-- 1. Extend report_sections.section_key CHECK
--    Expand only — old daily keys remain valid (Rules §6.4).
-- ---------------------------------------------------------------------------
ALTER TABLE report_sections
  DROP CONSTRAINT report_sections_section_key_check;

ALTER TABLE report_sections
  ADD CONSTRAINT report_sections_section_key_check
  CHECK (section_key IN (
    -- daily (Module 5)
    'header', 'per_member', 'aggregate', 'project_summary', 'highlight', 'risk_flags',
    -- weekly (Module 6)
    'weekly_team_summary', 'weekly_per_member', 'weekly_aggregate',
    'weekly_highlight', 'weekly_heartbeat'
  ));

-- The existing singleton uniqueness index for non-per_member sections covers
-- weekly singleton sections automatically because the WHERE clause is
-- `section_key != 'per_member'` — weekly_per_member rows are multi-row like
-- per_member.  However, we need a separate singleton guard for weekly sections
-- that are singletons.
-- Drop and recreate the index with the updated exclusion set.
DROP INDEX IF EXISTS report_sections_singleton_uidx;

CREATE UNIQUE INDEX report_sections_singleton_uidx
  ON report_sections (report_id, section_key)
  WHERE section_key NOT IN ('per_member', 'weekly_per_member');

-- ---------------------------------------------------------------------------
-- 2. weekly_narrative_cache
-- ---------------------------------------------------------------------------

-- Stores the generated weekly narrative for one developer for one week.
-- Keyed (workspace_id, membership_id, week_start) — one row per developer
-- per ISO week (week_start = Monday).
--
-- Consent model (Rules §4): this table stores the narrative text that the
-- developer always has access to in their personal view.  Whether the manager
-- can read it is determined at query time by ai_narrative_consent — this table
-- does NOT enforce consent (that is the application layer's job, as per
-- Rules §4.2.1).
--
-- plan_tier_at_generation: records which plan was active when the narrative
-- was generated.  On Growth we generate full AI narratives; on Starter we
-- generate basic summaries; on Free we skip generation entirely.  This lets
-- the reader know whether an upgrade would unlock richer content.
CREATE TABLE weekly_narrative_cache (
  id               UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id     UUID        NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  membership_id    UUID        NOT NULL,

  -- Monday of the ISO week this narrative covers (YYYY-MM-DD).
  week_start       DATE        NOT NULL,

  -- Workspace-local date of the digest day (e.g. Friday of that week).
  -- Stored for display and to drive the "covers Monday through digest day"
  -- language in the narrative.
  digest_date      DATE        NOT NULL,

  -- The rendered narrative paragraph (second-person, constructive).
  -- NULL when plan is 'free' (narrative not generated) or when the AI call
  -- failed and a fallback metric summary was stored in metric_summary instead.
  narrative        TEXT,

  -- One actionable suggestion derived from the developer's own data.
  -- NULL on Free or on AI failure.
  suggestion       TEXT,

  -- Lightweight metric summary always generated regardless of plan tier:
  -- JSON object { commits, activeDays, streakDays, busiestDay,
  --               mostActiveProject, prsOpened, prsMerged, prsReviewed,
  --               intentDistribution }.
  -- Serialised as JSONB so the developer personal view can read metrics
  -- without re-querying dev_weekly_aggregates.
  metric_summary   JSONB       NOT NULL DEFAULT '{}',

  -- Detected patterns that triggered gentle nudges
  -- (e.g. 'late_night', 'every_weekend').
  detected_patterns TEXT[]     NOT NULL DEFAULT '{}',

  -- Confidence level from the LLM: 'high' | 'medium' | 'low'.
  -- NULL when narrative was not generated.
  confidence       TEXT
                   CHECK (confidence IN ('high', 'medium', 'low')),

  -- Plan at generation time: 'free' | 'starter' | 'growth'.
  -- Used by the developer personal view to show "upgrade to unlock" prompts.
  plan_tier_at_generation TEXT NOT NULL
                   CHECK (plan_tier_at_generation IN ('free', 'starter', 'growth')),

  -- Whether the narrative passed the tone guardrail check.
  -- NULL = not attempted (Free plan). TRUE = passed. FALSE = failed
  -- (narrative was dropped, metric_summary only).
  tone_guardrail_passed BOOLEAN,

  generated_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now(),

  -- One narrative row per developer per week.
  UNIQUE (workspace_id, membership_id, week_start)
);

-- Supports: developer personal view "My Week in Code" — fetches their own
-- most recent narratives (Module 9.2).
CREATE INDEX weekly_narrative_cache_membership_week_idx
  ON weekly_narrative_cache (membership_id, week_start DESC);

-- Supports: report generation — load all narratives for a workspace for a
-- given week to build weekly_per_member sections.
CREATE INDEX weekly_narrative_cache_workspace_week_idx
  ON weekly_narrative_cache (workspace_id, week_start);
