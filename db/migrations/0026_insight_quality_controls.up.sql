-- Module 4.8 — Insight Quality Controls (PRD §4.8, Rules §4.7/§9)
--
-- Adds the two pieces of 4.8 not already covered by migration 0025:
--
--   insight_shares
--     "Manager edit before share" (PRD §4.8). When a manager wants to share
--     an AI-drafted insight with the developer it concerns, they may edit the
--     body first. Both the original and edited bodies are persisted — the
--     edited version is what the developer sees, the original remains
--     available for prompt-tuning analytics and audit.
--
--     Sharing is only permitted for insights where the subject is a named,
--     consenting developer (subject_type='developer' AND
--     is_aggregate_only=false) — enforced at the service layer via
--     ConsentGuard before this row is written (Rules §4.2.1). Sharing an
--     anonymous/aggregate-only insight by routing it to a specific developer
--     would leak the underlying individual signal, which is forbidden
--     (PRD §4.3, Rules §4.3).
--
--     Audit: insight.shared is written to audit_log in the SAME transaction
--     as the insert (Rules §4.7.1).
--
--   prompt_version_accuracy (view)
--     Ranks (prompt_key, prompt_version) by manager feedback accuracy rate —
--     "an analytics view ranks prompt versions by accuracy feedback rate."
--     Read-only aggregate over `insights`; no individual developer data is
--     exposed (counts only), so no ConsentGuard applies (Rules §4.2.1).

-- ---------------------------------------------------------------------------
-- insight_shares
-- ---------------------------------------------------------------------------
CREATE TABLE insight_shares (
  id                        UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id              UUID        NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  insight_id                UUID        NOT NULL REFERENCES insights(id) ON DELETE CASCADE,

  -- Manager (or admin) who performed the share.
  shared_by_user_id         UUID        NOT NULL REFERENCES users(id) ON DELETE RESTRICT,

  -- Developer this share is addressed to. Must be the same membership as
  -- insights.subject_id when insights.subject_type='developer' — enforced at
  -- the service layer (no cross-subject sharing).
  shared_with_membership_id UUID        NOT NULL REFERENCES memberships(id) ON DELETE CASCADE,

  -- The insight body at the time of sharing, before manager edits.
  original_body             TEXT        NOT NULL,

  -- The body the developer actually sees. May be identical to
  -- original_body if the manager shared without editing.
  edited_body               TEXT        NOT NULL,

  created_at                TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Supports: "insights shared with me" (developer personal view, PRD §9),
-- newest first.
CREATE INDEX insight_shares_recipient_idx
  ON insight_shares (workspace_id, shared_with_membership_id, created_at DESC);

-- Supports: "all shares for a given insight" (audit / quality-control review).
CREATE INDEX insight_shares_insight_idx
  ON insight_shares (insight_id, created_at DESC);

-- ---------------------------------------------------------------------------
-- prompt_version_accuracy (view) — ranks prompt versions by feedback accuracy
-- ---------------------------------------------------------------------------
CREATE VIEW prompt_version_accuracy AS
SELECT
  workspace_id,
  prompt_key,
  prompt_version,
  COUNT(*)::bigint                                                    AS total_insights,
  COUNT(manager_feedback)::bigint                                     AS feedback_count,
  COUNT(*) FILTER (WHERE manager_feedback = 'accurate')::bigint       AS accurate_count,
  COUNT(*) FILTER (WHERE manager_feedback = 'inaccurate')::bigint     AS inaccurate_count,
  CASE
    WHEN COUNT(manager_feedback) = 0 THEN NULL
    ELSE ROUND(
      COUNT(*) FILTER (WHERE manager_feedback = 'accurate')::numeric
      / COUNT(manager_feedback)::numeric,
      4
    )
  END                                                                  AS accuracy_rate
FROM insights
GROUP BY workspace_id, prompt_key, prompt_version;
