-- 0055_week_in_code.up.sql
-- Module 9.2: My Week in Code (PRD §9.2)
--
-- Adds two new tables:
--
--   weekly_narratives      — AI-generated weekly narrative paragraphs, one per
--                            developer per week.  Produced by the ai.weekly_narrative
--                            BullMQ worker (Friday evening per workspace config).
--                            Distinct from the manager-facing Module 6.3 narrative
--                            (same content, same source, but stored here for fast
--                            /me/week-in-code reads without consent coupling).
--
--   week_in_code_shares    — Records every time a developer generates a shareable
--                            image card via POST /me/week-in-code/share.  Used for:
--                              (a) rate limiting — 5 shares per developer per day
--                              (b) caching the most recent share URL so GET returns it
--
-- Expand phase (Rules §6.4): additive only.

-- ---------------------------------------------------------------------------
-- weekly_narratives
-- ---------------------------------------------------------------------------

CREATE TABLE weekly_narratives (
  id               UUID        PRIMARY KEY DEFAULT gen_random_uuid(),

  membership_id    UUID        NOT NULL REFERENCES memberships(id) ON DELETE CASCADE,
  workspace_id     UUID        NOT NULL REFERENCES workspaces(id)  ON DELETE CASCADE,

  -- ISO Monday of the week this narrative covers
  week_start       DATE        NOT NULL,

  -- AI-generated paragraph in second person, constructive, no raw line counts
  -- (the no-raw-counts rule applies to this narrative body only — see PRD §6.3)
  narrative_text   TEXT        NOT NULL,

  -- Prompt traceability (Rules §9.5 — prompts are versioned)
  prompt_key       TEXT,
  prompt_version   INT,

  -- Whether the tone guardrail passed on final generation attempt
  tone_passed      BOOLEAN     NOT NULL DEFAULT TRUE,

  -- Confidence carries over from the insight context
  confidence       TEXT        NOT NULL DEFAULT 'high'
                               CHECK (confidence IN ('high','medium','low')),

  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now(),

  -- One narrative per developer per week (worker upserts on re-run)
  UNIQUE (membership_id, week_start)
);

CREATE INDEX weekly_narratives_membership_week_idx
  ON weekly_narratives (membership_id, week_start DESC);

-- ---------------------------------------------------------------------------
-- week_in_code_shares
-- ---------------------------------------------------------------------------

CREATE TABLE week_in_code_shares (
  id                  UUID        PRIMARY KEY DEFAULT gen_random_uuid(),

  membership_id       UUID        NOT NULL REFERENCES memberships(id) ON DELETE CASCADE,

  -- Which week's narrative this image covers
  week_start          DATE        NOT NULL,

  -- Object storage key (e.g. 'shares/<membership_id>/<id>.png')
  object_key          TEXT        NOT NULL,

  -- Pre-signed URL returned to the developer; regeneratable on demand
  signed_url          TEXT        NOT NULL,

  -- Signed URLs expire after 30 days per PRD §13.4; we track this so the API
  -- can warn when a previously returned URL has expired
  signed_url_expires_at TIMESTAMPTZ NOT NULL,

  created_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Rate-limit index: count shares by membership in a calendar day
CREATE INDEX week_in_code_shares_rate_limit_idx
  ON week_in_code_shares (membership_id, created_at DESC);

-- Latest-share lookup for GET /me/week-in-code
CREATE INDEX week_in_code_shares_membership_week_idx
  ON week_in_code_shares (membership_id, week_start DESC, created_at DESC);
