-- =============================================================================
-- 0042_team_aggregates_intent_active_days.up.sql
-- PRD Module 7.2 — Team KPI Dashboard
--
-- Adds two columns to team_aggregates that are required by the Team KPI
-- dashboard endpoint but were missing from the Module 3.5 schema:
--
--   intent_distribution  JSONB
--     Rolled-up commit-intent counts for the period across all workspace
--     members. Same closed-key schema as dev_daily_aggregates.intent_distribution:
--     {"feature": N, "bugfix": N, "refactor": N, "test": N, "docs": N,
--      "chore": N, "unclassified": N}
--     Populated by summing intent_distribution from dev_daily_aggregates for
--     all workspace members in [period_start, period_end] (workspace-tz dates).
--     DEFAULT '{}' — empty means "no classified commits in the period".
--
--   active_days_count  SMALLINT
--     Number of distinct calendar days within [period_start, period_end] on
--     which the workspace had at least one commit from any member.
--     For 'daily' rows: 0 or 1.
--     For 'weekly' rows: 0..7.
--     Used to compute active_days_percentage at query time:
--       active_days_count / calendar_days_in_range * 100
--     where calendar_days_in_range = (period_end - period_start + 1).
--     Stored (not computed at query time) so the dashboard rollup can SUM
--     active_days_count across multiple daily rows without double-counting.
--     Default 0 — old rows without recompute show 0%.
--
-- Both columns are added with NON-NULL defaults so the existing rows remain
-- valid without a backfill (expand phase, Rules §6.4). The recompute worker
-- will populate them when next triggered per workspace.
--
-- Depends on: 0022_team_aggregates.up.sql
-- Down: 0042_team_aggregates_intent_active_days.down.sql
-- =============================================================================

ALTER TABLE team_aggregates
  ADD COLUMN IF NOT EXISTS intent_distribution JSONB    NOT NULL DEFAULT '{}';

ALTER TABLE team_aggregates
  ADD COLUMN IF NOT EXISTS active_days_count   SMALLINT NOT NULL DEFAULT 0;

-- ── Seed prompt template for Today's Pulse one-line narrative ────────────────
-- Rules §9.5: prompts live in prompt_templates, not inline in code.
-- Activated by: team-kpis.service.ts → TodayPulseService.buildNarrative()
--
-- Placeholders:
--   {{total_commits}}           — total commits rolled up across range
--   {{active_days_percentage}}  — e.g. "71.4"
--   {{pr_merge_rate}}           — e.g. "0.82"
--   {{top_intent}}              — highest-count intent category
--   {{insight_summaries}}       — bullet list of team insight bodies (max 3)
--
-- Output: one constructive sentence summarising team activity for the period.
INSERT INTO prompt_templates (key, version, body, active)
VALUES (
  'today_pulse_narrative',
  1,
  E'You are a concise engineering team coach. Given the following team metrics for '
    'the selected period, write EXACTLY ONE short, constructive sentence (max 20 words) '
    'summarising the team''s activity. Never mention individual developers. Never rank. '
    'Never use punitive language.\n\n'
    'Metrics:\n'
    '- Total commits: {{total_commits}}\n'
    '- Active days: {{active_days_percentage}}% of the period\n'
    '- PR merge rate: {{pr_merge_rate}}\n'
    '- Dominant commit intent: {{top_intent}}\n'
    '- Recent insights: {{insight_summaries}}\n\n'
    'Write one sentence only. No bullet points. No preamble.',
  true
);
