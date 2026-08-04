-- Module 13.4 — Shareable Snapshots (PRD §13.4)
--
-- Stores frozen, read-only dashboard snapshot artifacts.  The raw access
-- token is returned once at creation and NEVER stored — only its SHA-256
-- hash is persisted (token_hash).  A 30-byte random URL-safe base64 token
-- provides 240 bits of entropy; brute-force is infeasible.
--
-- rendered_payload: the dashboard data as it was at creation time, already
-- consent-projected.  Immutable — consent changes after creation do NOT
-- affect existing snapshots (PRD §13.4 "does not update after generation").
--
-- extended_count: capped at 3 (enforced at application layer, documented
-- here for migration reviewers).
--
-- Indexes:
--   token_hash: primary lookup path for the public endpoint (equality only).
--   (workspace_id, created_at DESC): list endpoint cursor pagination.

CREATE TABLE shareable_snapshots (
  id                   UUID        NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  workspace_id         UUID        NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  created_by_user_id   UUID        REFERENCES users(id) ON DELETE SET NULL,
  view_kind            TEXT        NOT NULL CHECK (view_kind IN ('team', 'project', 'individual')),
  scope                JSONB       NOT NULL,
  -- Frozen consent-projected data. Never mutated after INSERT.
  rendered_payload     JSONB       NOT NULL,
  -- SHA-256 hex of the raw access token. Raw token never stored.
  token_hash           TEXT        NOT NULL UNIQUE,
  created_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at           TIMESTAMPTZ NOT NULL,
  extended_count       SMALLINT    NOT NULL DEFAULT 0,
  revoked_at           TIMESTAMPTZ,
  view_count           INTEGER     NOT NULL DEFAULT 0,
  last_viewed_at       TIMESTAMPTZ
);

CREATE INDEX shareable_snapshots_workspace_created_idx
  ON shareable_snapshots (workspace_id, created_at DESC);
