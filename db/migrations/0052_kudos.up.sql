-- =============================================================================
-- 0052_kudos.up.sql
-- Module 9.5 — Kudos and Peer Recognition (PRD §9.5)
--
-- Kudos are the ONE exception to the Module-9 private rule: they are
-- workspace-visible by design, not private.  A developer can send a one-click
-- kudos to a colleague's PR or commit; both giver and receiver are visible
-- to all workspace members.
--
-- Plan gating: ALL plans (Free / Starter / Growth) — kudos is a low-cost
-- trust feature per PRD.
--
-- New tables
-- ----------
--   kudos
--     Core kudos fact table.  One row per kudos event.
--     Idempotent by (from_membership_id, target_kind, target_ref) —
--     a developer can only kudos the same PR/commit once (ON CONFLICT DO NOTHING
--     enforced at the application ON CONFLICT + a UNIQUE index here).
--
--   kudos_daily_counts
--     Per-(membership, workspace_date) running tally used for the 50-kudos-per-day
--     rate limit (task spec).  Updated in the same transaction as the kudos insert.
--     Keyed on (membership_id, count_date); count_date is the workspace-local
--     calendar date.  A missing row means zero kudos given that day (the service
--     treats absence as 0).  Only INSERT / upsert from the kudos write path; never
--     decremented (kudos are immutable — there is no delete).
--
-- New column on notifications
-- ---------------------------
--   notifications.source_kudos_id
--     FK back to kudos(id) ON DELETE SET NULL, parallel to source_anomaly_id.
--     Allows the notification history surface to link a "kudos received" in-app
--     notification back to the originating kudos row (for deep-link support).
--
-- Index rationale (Rules §5.5.1 — every new query pattern adds its index)
-- ------------------------------------------------------------------------
--   kudos_workspace_receiver_idx  (workspace_id, to_membership_id, created_at DESC)
--     Supports: GET /me/kudos (received), GET /team/kudos top_receivers.
--
--   kudos_workspace_giver_idx     (workspace_id, from_membership_id, created_at DESC)
--     Supports: GET /me/kudos (given), GET /team/kudos top_givers.
--
--   kudos_workspace_week_idx      (workspace_id, created_at DESC)
--     Supports: GET /team/kudos this_week total / top-N within the week window
--     without needing the giver/receiver sub-filter.
--
--   kudos_dedup_uidx              UNIQUE (from_membership_id, target_kind, target_ref)
--     Enforces the one-kudos-per-(giver, PR/commit) idempotency constraint at the
--     database level so ON CONFLICT DO NOTHING is reliable even under concurrent
--     requests from the same user.
--
-- Rules §5.6.1  — UUID PK via gen_random_uuid().
-- Rules §5.6.3  — TIMESTAMPTZ everywhere.
-- Rules §5.6.5  — enumerated values as TEXT NOT NULL with CHECK.
-- Rules §5.6.6  — all FK ON DELETE behaviour explicit.
-- Rules §5.7    — no source code; target_ref stores PR UUID / commit UUID only.
-- Down: 0052_kudos.down.sql
-- =============================================================================

-- ---------------------------------------------------------------------------
-- 1.  kudos — core fact table
-- ---------------------------------------------------------------------------

CREATE TABLE kudos (
  id                   UUID          PRIMARY KEY DEFAULT gen_random_uuid(),

  workspace_id         UUID          NOT NULL
                       REFERENCES workspaces(id)  ON DELETE CASCADE,

  -- The member sending the kudos.
  from_membership_id   UUID          NOT NULL
                       REFERENCES memberships(id) ON DELETE RESTRICT,

  -- The member receiving the kudos.
  to_membership_id     UUID          NOT NULL
                       REFERENCES memberships(id) ON DELETE RESTRICT,

  -- What kind of artifact is being recognised.
  -- 'pr'     → target_ref is a pull_requests.id UUID.
  -- 'commit' → target_ref is a commits.id UUID.
  target_kind          TEXT          NOT NULL
                       CHECK (target_kind IN ('pr', 'commit')),

  -- UUID of the PR or commit being recognised.
  -- Not a hard FK because commits.id and pull_requests.id are in different
  -- tables and Postgres does not support polymorphic FKs.  The service
  -- validates existence before inserting (§8.3 service-layer constraint).
  target_ref           TEXT          NOT NULL,

  -- Optional message — 280-character cap, NULL = one-click kudos.
  message              TEXT
                       CHECK (char_length(message) <= 280),

  created_at           TIMESTAMPTZ   NOT NULL DEFAULT now()
);

COMMENT ON TABLE kudos IS
  'Workspace-visible peer kudos (PRD §9.5).  One row per kudos event.  '
  'Giver and receiver are both visible to all workspace members.  '
  'Available on all plans (Free / Starter / Growth).';

COMMENT ON COLUMN kudos.from_membership_id IS
  'The kudos giver.  ON DELETE RESTRICT: membership removal does not cascade-delete '
  'historical kudos — past kudos remain visible with the member''s name (task spec).';

COMMENT ON COLUMN kudos.to_membership_id IS
  'The kudos receiver.  Same RESTRICT semantics as from_membership_id.';

COMMENT ON COLUMN kudos.target_ref IS
  'UUID of the PR (pull_requests.id) or commit (commits.id) being recognised.  '
  'Not a hard FK — polymorphic reference validated at service layer.';

COMMENT ON COLUMN kudos.message IS
  'Optional recognition message, max 280 characters.  NULL = one-click kudos.';

-- ── Indexes ──────────────────────────────────────────────────────────────────

-- Uniqueness: one kudos per (giver, target_kind, target_ref).
-- ON CONFLICT DO NOTHING on this index makes POST /kudos idempotent.
CREATE UNIQUE INDEX kudos_dedup_uidx
  ON kudos (from_membership_id, target_kind, target_ref);

-- Supports: GET /me/kudos (received list) + GET /team/kudos top_receivers.
CREATE INDEX kudos_workspace_receiver_idx
  ON kudos (workspace_id, to_membership_id, created_at DESC);

-- Supports: GET /me/kudos (given list) + GET /team/kudos top_givers.
CREATE INDEX kudos_workspace_giver_idx
  ON kudos (workspace_id, from_membership_id, created_at DESC);

-- Supports: GET /team/kudos total_this_week (workspace-wide date-range scan).
CREATE INDEX kudos_workspace_week_idx
  ON kudos (workspace_id, created_at DESC);

-- ---------------------------------------------------------------------------
-- 2.  kudos_daily_counts — per-(member, day) rate-limit counter
-- ---------------------------------------------------------------------------
--
-- The 50-kudos-per-day-per-giver limit (task spec) is enforced by reading
-- this table before each insert.  The row is upserted (count++) in the same
-- transaction as the kudos insert, so the count and the kudos row are always
-- consistent.  The service rejects the insert if count >= 50 before the
-- upsert.  count_date is the workspace-local calendar date supplied by the
-- application layer.

CREATE TABLE kudos_daily_counts (
  membership_id   UUID          NOT NULL
                  REFERENCES memberships(id) ON DELETE CASCADE,

  -- Workspace-local calendar date ('YYYY-MM-DD') supplied by the application.
  count_date      DATE          NOT NULL,

  given_count     INT           NOT NULL DEFAULT 0
                  CHECK (given_count >= 0),

  updated_at      TIMESTAMPTZ   NOT NULL DEFAULT now(),

  PRIMARY KEY (membership_id, count_date)
);

COMMENT ON TABLE kudos_daily_counts IS
  'Per-(member, workspace-local date) kudos-sent counter.  Used for the '
  '50-kudos/day rate limit (task spec).  Upserted in the same transaction '
  'as the kudos insert.  Never decremented (kudos are immutable).';

-- ---------------------------------------------------------------------------
-- 3.  notifications — add source_kudos_id column (expand phase)
-- ---------------------------------------------------------------------------
--
-- Parallel to source_anomaly_id (0047).  ON DELETE SET NULL so deleting a
-- kudos row (not currently supported but forward-safe) does not cascade-delete
-- the notification history.
--
-- Expand phase (Rules §6.4): additive nullable column only.

ALTER TABLE notifications
  ADD COLUMN IF NOT EXISTS source_kudos_id UUID
    REFERENCES kudos(id) ON DELETE SET NULL;

COMMENT ON COLUMN notifications.source_kudos_id IS
  'Links a "kudos_received" in-app notification back to the originating kudos '
  'row (for deep-link support in Module 10).  NULL for all non-kudos notification types.';

-- Supports: "which notifications were fanned out for this kudos" (debug/audit).
CREATE INDEX notifications_source_kudos_idx
  ON notifications (source_kudos_id)
  WHERE source_kudos_id IS NOT NULL;
