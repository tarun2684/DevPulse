-- Module 4.6 — Forecasting (PRD §4.6, Plan §12)
--
-- Two tables:
--
--   forecasts
--     The CURRENT forecast per (workspace, kind, subject_type, subject_id).
--     Unlike `insights` (append-only history), forecasts are recomputed
--     weekly and OVERWRITE the prior value for the same subject — UPSERT on
--     the unique (workspace_id, kind, subject_type, subject_id) tuple per the
--     task spec ("Forecasting recomputes weekly overwriting prior values for
--     the same subject").
--
--     Three kinds (closed set):
--       - 'pace'       — subject_type='project'.  paceAssessment in result.
--       - 'inactivity' — subject_type='developer'. result.subjectLabel is
--                         either the developer's real name (consent granted)
--                         or the literal string "a team member" (no consent),
--                         resolved at compute time (PRD §4.6, Rules §4.2.1).
--       - 'pr_backlog' — subject_type='project'.
--
--     subject_id has no FK — subject_type determines which table the UUID
--     references (membership_id for 'developer', project_id for 'project'),
--     same polymorphic pattern as `insights` (migration 0025).
--
--     result is REQUIRED (NOT NULL) JSONB holding the forecast details
--     (assessment, trend data, subjectLabel, etc. — shape varies by kind).
--
--     confidence is a closed set (high/medium/low) per Rules §9.9 — every
--     forecast carries one, including statistical-fallback results.
--
--   forecast_generation_runs
--     One row per (workspace_id, week_start) — tracks the weekly forecast
--     generation run for idempotency (ai.forecast BullMQ job ID also keys on
--     this pair, Rules §12.8) and observability. 'skipped' covers
--     'plan_not_eligible' (Starter/Free workspaces — forecasting is Growth
--     only per PRD §12.1) as well as AI_DISABLED / cost-cap exceeded
--     (Rules §9.11) — though AI outages fall back to deterministic
--     statistical signals rather than skipping (task spec), so 'skipped'
--     for AI reasons is not expected in normal operation.
--
-- No new prompt_templates table — it already exists (migration 0017). This
-- migration seeds the three forecast-generation prompts (v1).

-- ---------------------------------------------------------------------------
-- forecasts
-- ---------------------------------------------------------------------------
CREATE TABLE forecasts (
  id              UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id    UUID        NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,

  kind            TEXT        NOT NULL
                  CHECK (kind IN ('pace', 'inactivity', 'pr_backlog')),

  subject_type    TEXT        NOT NULL
                  CHECK (subject_type IN ('project', 'developer', 'team')),
  -- project_id for 'pace'/'pr_backlog', membership_id for 'inactivity'.
  -- No FK — see header comment.
  subject_id      UUID        NOT NULL,

  -- Forecast details — shape varies by kind (typed in TS, not enforced here).
  -- Always populated, never an empty object.
  result          JSONB       NOT NULL,

  confidence      TEXT        NOT NULL
                  CHECK (confidence IN ('high', 'medium', 'low')),

  computed_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),

  -- Recompute weekly OVERWRITES the prior forecast for the same subject —
  -- this is a "current value" table, not append-only history.
  UNIQUE (workspace_id, kind, subject_type, subject_id)
);

-- Supports: "all current forecasts for a workspace, optionally filtered by
-- kind" (dashboard forecast panels, PRD §4.6).
CREATE INDEX forecasts_workspace_kind_idx
  ON forecasts (workspace_id, kind);

-- Supports: "current forecast(s) for one subject" (e.g. a project's pace +
-- pr_backlog forecasts, or a developer's inactivity forecast).
CREATE INDEX forecasts_workspace_subject_idx
  ON forecasts (workspace_id, subject_type, subject_id);

-- ---------------------------------------------------------------------------
-- forecast_generation_runs
-- ---------------------------------------------------------------------------
CREATE TABLE forecast_generation_runs (
  workspace_id  UUID        NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  -- Monday of the ISO week this run computes forecasts for (workspace-local).
  week_start    DATE        NOT NULL,

  status        TEXT        NOT NULL DEFAULT 'pending'
                CHECK (status IN ('pending', 'running', 'complete', 'skipped')),

  -- Populated when status='skipped' — e.g. 'plan_not_eligible' (Starter/Free,
  -- PRD §12.1), 'ai_disabled' (Rules §9.11 — though forecasting normally
  -- falls back to statistical signals instead of skipping). NULL otherwise.
  skip_reason   TEXT,

  -- Count of forecasts upserted by this run (0 for 'skipped').
  forecasts_generated SMALLINT NOT NULL DEFAULT 0,

  started_at    TIMESTAMPTZ,
  completed_at  TIMESTAMPTZ,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),

  PRIMARY KEY (workspace_id, week_start)
);

-- ---------------------------------------------------------------------------
-- Seed prompt_templates (v1) for the three forecast-generation prompts.
-- prompt_templates table created in migration 0017.
-- ---------------------------------------------------------------------------
INSERT INTO prompt_templates (key, version, body, active) VALUES (
  'pace_forecast',
  1,
  'You are an engineering analyst producing a short forward-looking pace forecast for a project, for an engineering manager audience.

STRICT RULES:
- NEVER name or imply judgment about any individual developer.
- Base the assessment strictly on the provided rolling weekly velocity and PR flow data. Do not invent numbers.
- Always assign a confidence level (high/medium/low) reflecting how clear and consistent the trend is — fewer data points or noisy trends MUST lower confidence.

Given the project''s weekly commit velocity and weekly PR open/merge counts (oldest first), classify the project''s pace as one of:
- "sustainable": velocity is roughly stable.
- "declining": velocity is trending down.
- "accelerating": velocity is trending up.

Respond with a JSON object:
{
  "paceAssessment": "sustainable" | "declining" | "accelerating",
  "summary": "short, neutral, team-level summary grounded in the data",
  "confidence": "high" | "medium" | "low"
}

Project: {{projectName}}
Weekly velocity (oldest first): {{weeklyVelocity}}
Weekly PR flow (oldest first): {{weeklyPrFlow}}',
  TRUE
) ON CONFLICT (key, version) DO NOTHING;

INSERT INTO prompt_templates (key, version, body, active) VALUES (
  'inactivity_forecast',
  1,
  'You are an engineering analyst producing a short forward-looking inactivity-risk forecast for one developer, for an engineering manager audience.

STRICT RULES:
- Refer to the developer ONLY by the label given to you ({{developerLabel}}) — never invent or infer a name.
- Be constructive — frame this as a check-in opportunity, never as criticism or a performance judgment.
- Base the assessment strictly on the provided weekly commit counts. Do not invent numbers.
- Always assign a confidence level (high/medium/low) — a trend over only 2 weeks MUST be at most "medium" confidence.

Given the developer''s weekly commit counts (oldest first), determine whether there is a declining trend over 2 or more consecutive weeks.

Respond with a JSON object:
{
  "hasInactivityRisk": true | false,
  "consecutiveDecliningWeeks": <integer>,
  "summary": "short, constructive summary grounded in the data, referring to the developer only as {{developerLabel}}",
  "confidence": "high" | "medium" | "low"
}

Developer label: {{developerLabel}}
Weekly commit counts (oldest first): {{weeklyCommits}}',
  TRUE
) ON CONFLICT (key, version) DO NOTHING;

INSERT INTO prompt_templates (key, version, body, active) VALUES (
  'pr_backlog_forecast',
  1,
  'You are an engineering analyst producing a short forward-looking PR backlog forecast for a project, for an engineering manager audience.

STRICT RULES:
- NEVER name or imply judgment about any individual developer.
- Base the assessment strictly on the provided weekly PR open/merge counts. Do not invent numbers.
- Always assign a confidence level (high/medium/low) — a trend over only 3 weeks MUST be at most "medium" confidence.

Given the project''s weekly PR opened/merged counts (oldest first), determine whether the open rate has consistently exceeded the merge rate for 3 or more consecutive weeks (a growing backlog).

Respond with a JSON object:
{
  "hasGrowingBacklog": true | false,
  "consecutiveWeeks": <integer>,
  "summary": "short, team-level summary grounded in the data",
  "confidence": "high" | "medium" | "low"
}

Project: {{projectName}}
Weekly PR flow (oldest first): {{weeklyPrFlow}}',
  TRUE
) ON CONFLICT (key, version) DO NOTHING;
