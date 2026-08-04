-- Module 4.1 — AI Provider Architecture (PRD §4.1, Rules §9)
--
-- Two tables:
--
--   workspace_ai_settings
--     One row per workspace. Holds the workspace-level AI feature toggle
--     (PRD §4.1, §11.6), the active provider key (config-only switch per
--     Rules §9.4 — never a code change), and the insight frequency /
--     sensitivity settings consumed by Module 4.2 onward (PRD §11.6).
--     daily_cost_cap_usd_cents is the per-workspace AI cost budget
--     (Rules §9.10) — money stored as BIGINT cents (Rules §5.6.4).
--
--   ai_provider_usage
--     Append-only daily counters per (workspace, date, provider). Used by
--     the cost-cap alert at 80% (Rules §9.10) and the admin AI usage
--     endpoint. One row is upserted per day per provider.
--
-- No individual-developer data is stored in either table — both are
-- workspace-level configuration/usage, so no ConsentGuard is required
-- (Rules §4.2.1 applies only to individual-data paths).
--
-- Audit: changes to workspace_ai_settings are written to audit_log in the
-- same transaction as the update (Rules §4.7.1, §13.8) — handled in
-- AiSettingsService, not via trigger.

-- ---------------------------------------------------------------------------
-- workspace_ai_settings
-- ---------------------------------------------------------------------------
CREATE TABLE workspace_ai_settings (
  workspace_id              UUID        PRIMARY KEY
                            REFERENCES workspaces(id) ON DELETE CASCADE,

  -- Workspace-level AI feature toggle (PRD §4.1, §11.6). When FALSE, all AI
  -- calls are skipped — AiGateService.assertAiAvailable() throws AI_DISABLED
  -- and callers degrade gracefully (Rules §9.11, §8.4.8).
  ai_enabled                BOOLEAN     NOT NULL DEFAULT TRUE,

  -- Active provider adapter key, e.g. 'anthropic', 'mock'. Resolved by
  -- ProviderFactory to a concrete LLMProvider implementation. Switching
  -- providers is this single config change — no code change (Rules §9.4).
  provider_key              TEXT        NOT NULL DEFAULT 'anthropic',

  -- Insight generation cadence (PRD §11.6, consumed by Module 4.2).
  insight_frequency         TEXT        NOT NULL DEFAULT 'daily'
                            CHECK (insight_frequency IN ('daily','weekly','both')),

  -- Insight tone/sensitivity (PRD §11.6, Module 4.8 quality controls).
  insight_sensitivity       TEXT        NOT NULL DEFAULT 'standard'
                            CHECK (insight_sensitivity IN ('conservative','standard')),

  -- Hard daily AI cost cap in USD cents (Rules §5.6.4, §9.10). An alert
  -- fires when ai_provider_usage.estimated_cost_usd_cents reaches 80% of
  -- this value for the current day. Default: $10.00/day.
  daily_cost_cap_usd_cents  BIGINT      NOT NULL DEFAULT 1000
                            CHECK (daily_cost_cap_usd_cents > 0),

  created_at                TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at                TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------------------
-- ai_provider_usage — daily per-provider usage counters (Rules §9.10)
-- ---------------------------------------------------------------------------
CREATE TABLE ai_provider_usage (
  id                        UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id              UUID        NOT NULL
                            REFERENCES workspaces(id) ON DELETE CASCADE,
  date                      DATE        NOT NULL,
  provider_key              TEXT        NOT NULL,

  call_count                BIGINT      NOT NULL DEFAULT 0
                            CHECK (call_count >= 0),

  -- Running estimate of spend for this provider/day, in USD cents.
  estimated_cost_usd_cents  BIGINT      NOT NULL DEFAULT 0
                            CHECK (estimated_cost_usd_cents >= 0),

  created_at                TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at                TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- One row per workspace/date/provider — supports INSERT ... ON CONFLICT
-- upserts from worker processes after each AI call (Rules §5.2.5).
CREATE UNIQUE INDEX ai_provider_usage_workspace_date_provider_uidx
  ON ai_provider_usage (workspace_id, date, provider_key);

-- Supports: "today's usage for a workspace" and "usage history range query"
-- (admin AI usage endpoint, cost-cap alert job).
CREATE INDEX ai_provider_usage_workspace_date_idx
  ON ai_provider_usage (workspace_id, date DESC);
