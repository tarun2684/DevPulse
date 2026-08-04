-- =============================================================================
-- 0015_backfill_jobs.up.sql
-- PRD Module 2.3 — Historical Backfill
--
-- Tables:
--
--   backfill_jobs       — one row per backfill operation (per repository).
--                         Tracks status, depth, progress cursors, rate-limit
--                         state, and final event/commit/PR counts.
--                         Resumable: the worker re-reads the saved cursor on
--                         restart so interrupted backfills continue from where
--                         they left off rather than starting over.
--
-- Design decisions:
--
--   One active job per repository:
--     The unique partial index ensures only one non-terminal job exists per
--     repository at a time.  A UNIQUE constraint on (repository_id) WHERE
--     status NOT IN ('completed','failed','cancelled') enforces this at the
--     DB level, not just application code.
--
--   Resumable cursor design:
--     `commits_cursor`  — the GitHub commit SHA / GitLab page number of the
--                          last successfully-processed page, stored after each
--                          page commit.  On restart the worker reads this and
--                          resumes from the next page.
--     `prs_cursor`      — same for pull requests / merge requests.
--     Both are JSONB so the format can differ by platform without schema changes.
--
--   Progress tracking:
--     Counters (events_fetched, events_ingested, events_skipped) are updated
--     after every page batch so the progress indicator reflects live state
--     without querying raw_events.
--
--   Rate-limit state:
--     `requests_made` and `window_reset_at` are stored so a restarted worker
--     can reconstruct the token bucket state and avoid hammering the API.
--
-- No FK to integrations — backfill_jobs outlives disconnected integrations for
-- historical audit.  Repository FK is CASCADE because if the repo row is removed,
-- the backfill job is irrelevant.
--
-- Depends on: 0006_repository_selection.up.sql (repositories table)
-- Down: 0015_backfill_jobs.down.sql
-- =============================================================================

CREATE TABLE backfill_jobs (
  id                UUID        PRIMARY KEY DEFAULT gen_random_uuid(),

  workspace_id      UUID        NOT NULL
                    REFERENCES workspaces(id) ON DELETE CASCADE,
  repository_id     UUID        NOT NULL
                    REFERENCES repositories(id) ON DELETE CASCADE,
  integration_id    UUID        NOT NULL,   -- stored for token lookup; no FK (see header)

  -- Platform sourced from the repository row at job creation time
  platform          TEXT        NOT NULL CHECK (platform IN ('github', 'gitlab')),

  -- How far back to fetch history (admin-configurable: 30/60/90 days)
  depth_days        SMALLINT    NOT NULL DEFAULT 90
                    CHECK (depth_days IN (30, 60, 90)),

  -- The earliest date we should fetch events for this job
  -- Computed as: NOW() - depth_days at job creation time (fixed, not rolling)
  cutoff_date       TIMESTAMPTZ NOT NULL,

  -- Job lifecycle state
  status            TEXT        NOT NULL DEFAULT 'pending'
                    CHECK (status IN (
                      'pending',     -- queued, not yet picked up by a worker
                      'running',     -- worker is actively fetching
                      'completed',   -- all pages fetched and normalized
                      'failed',      -- unrecoverable error; see error_message
                      'cancelled'    -- admin cancelled before completion
                    )),

  -- What triggered this backfill
  trigger_type      TEXT        NOT NULL DEFAULT 'auto'
                    CHECK (trigger_type IN (
                      'auto',    -- triggered automatically on first monitored=true
                      'manual'   -- admin triggered via API
                    )),

  -- The user who triggered a manual backfill (NULL for auto)
  triggered_by      UUID        REFERENCES users(id) ON DELETE SET NULL,

  -- ── Resumable cursors ────────────────────────────────────────────────────
  -- Stored as JSONB so the structure can vary by platform and event type.
  --
  -- GitHub commits cursor:   { "sha": "abc123", "page": 5 }
  -- GitHub PRs cursor:       { "page": 3, "last_pr_number": 42 }
  -- GitLab commits cursor:   { "page": 10 }
  -- GitLab MRs cursor:       { "page": 4 }
  --
  -- NULL = not started for this event type
  commits_cursor    JSONB,
  prs_cursor        JSONB,

  -- Flags: which phases are complete (allows commits + PRs to run independently)
  commits_done      BOOLEAN     NOT NULL DEFAULT FALSE,
  prs_done          BOOLEAN     NOT NULL DEFAULT FALSE,

  -- ── Progress counters (updated per page batch) ───────────────────────────
  pages_fetched     INT         NOT NULL DEFAULT 0,
  events_fetched    INT         NOT NULL DEFAULT 0,    -- raw events received from API
  events_ingested   INT         NOT NULL DEFAULT 0,    -- successfully normalized
  events_skipped    INT         NOT NULL DEFAULT 0,    -- excluded / dedup / consent-dropped
  commits_ingested  INT         NOT NULL DEFAULT 0,
  prs_ingested      INT         NOT NULL DEFAULT 0,

  -- ── Rate-limit state (persisted for resumability) ────────────────────────
  -- Requests consumed in the current rate-limit window
  rate_limit_requests_used   INT   NOT NULL DEFAULT 0,
  -- When the current window resets (NULL = unknown / first window)
  rate_limit_window_reset_at TIMESTAMPTZ,

  -- ── Error tracking ───────────────────────────────────────────────────────
  error_message     TEXT,
  last_error_at     TIMESTAMPTZ,
  retry_count       SMALLINT    NOT NULL DEFAULT 0,

  -- ── Timestamps ───────────────────────────────────────────────────────────
  started_at        TIMESTAMPTZ,
  completed_at      TIMESTAMPTZ,
  last_progress_at  TIMESTAMPTZ,   -- updated on every page batch (heartbeat)

  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- One active (non-terminal) backfill job per repository.
-- Terminal statuses (completed, failed, cancelled) are excluded so a new job
-- can be created after the previous one finishes.
CREATE UNIQUE INDEX backfill_jobs_repo_active_uidx
  ON backfill_jobs (repository_id)
  WHERE status NOT IN ('completed', 'failed', 'cancelled');

-- Admin list view: most recent job per repository
CREATE INDEX backfill_jobs_workspace_created_idx
  ON backfill_jobs (workspace_id, created_at DESC);

-- Worker pickup: find pending jobs in creation order
CREATE INDEX backfill_jobs_pending_idx
  ON backfill_jobs (created_at ASC)
  WHERE status = 'pending';

-- Progress view for a specific repository
CREATE INDEX backfill_jobs_repository_idx
  ON backfill_jobs (repository_id, created_at DESC);
