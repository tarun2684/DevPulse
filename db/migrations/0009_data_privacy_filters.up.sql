-- =============================================================================
-- 0009_data_privacy_filters.up.sql
-- PRD Module 1.8 — Data Privacy Filters
--
-- Adds the exclusion_rules table.  Each row represents one filter that the
-- ingestion normalization worker (Module 2.5, Phase 4) applies before
-- attributing a commit's changes to a developer's metrics.
--
-- Three filter types:
--
--   path        Excludes files matching a glob pattern.
--               Examples: "package-lock.json", "**/*.generated.ts", "dist/**"
--               Supports: * (any chars except /), ** (any chars including /)
--
--   extension   Excludes files with a specific extension.
--               Value must start with a dot: ".lock", ".min.js", ".pb.go"
--
--   min_lines   Excludes entire commits whose total net lines changed (after
--               path/extension filters) is below the threshold.
--               Default effective value: 1 (include all commits with ≥1 change).
--               An explicit rule raises the threshold above 1.
--
-- Scope:
--   repository_id NULL  — global: applies to all repositories in the workspace.
--   repository_id UUID  — per-repo: applies only to that specific repository.
--   A repository-level rule supplements (does not replace) global rules.
--
-- Forward-only enforcement:
--   "Changes apply to new data only" per PRD §1.8.  No backfill is triggered
--   when a rule is created or deleted.  The normalization worker applies the
--   current ruleset at processing time.
--
-- bot_accounts (from Module 1.5 / migration 0006) are handled separately.
-- The normalization worker checks both exclusion_rules and bot_accounts.
--
-- Depends on: 0002_workspace_consent.up.sql (workspaces, users)
--             0006_repository_selection.up.sql (repositories)
-- Down: 0009_data_privacy_filters.down.sql
-- =============================================================================

CREATE TABLE exclusion_rules (
  id            UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id  UUID        NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,

  -- NULL = global (applies to all repos in workspace).
  -- Non-NULL = per-repo (applies only to this repo).
  -- FK with CASCADE: deleting a repository removes its specific rules.
  repository_id UUID        REFERENCES repositories(id) ON DELETE CASCADE,

  -- Closed set (Rules §5.6.5 — TEXT + CHECK, not ENUM).
  type          TEXT        NOT NULL
                CHECK (type IN ('path', 'extension', 'min_lines')),

  -- Interpretation depends on type:
  --   path       → glob pattern string (no length bound on complex patterns)
  --   extension  → dot-prefixed string e.g. ".lock"
  --   min_lines  → numeric string e.g. "1", "10"
  value         TEXT        NOT NULL,

  -- Optional admin note explaining why the rule exists.
  description   TEXT,

  -- Who created the rule (for audit purposes beyond the audit_log entry).
  created_by    UUID        NOT NULL REFERENCES users(id) ON DELETE RESTRICT,

  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ── Indexes ──────────────────────────────────────────────────────────────────

-- Primary access pattern: list all rules for a workspace (optionally by type).
CREATE INDEX exclusion_rules_workspace_type_idx
  ON exclusion_rules (workspace_id, type);

-- Fast per-repo lookup for the "effective rules" query.
CREATE INDEX exclusion_rules_repository_idx
  ON exclusion_rules (repository_id)
  WHERE repository_id IS NOT NULL;

-- ── Min-lines uniqueness constraints ─────────────────────────────────────────
-- Only one min_lines rule per scope (global or per-repo).
-- Two separate partial unique indexes are required because:
--   • NULL != NULL in standard unique constraints — a separate index handles
--     the global (NULL repository_id) case.
--   • Non-NULL repository_ids use a composite unique index.

-- At most one global min_lines rule per workspace.
CREATE UNIQUE INDEX exclusion_rules_min_lines_global_uidx
  ON exclusion_rules (workspace_id)
  WHERE type = 'min_lines' AND repository_id IS NULL;

-- At most one per-repo min_lines rule per (workspace, repository).
CREATE UNIQUE INDEX exclusion_rules_min_lines_repo_uidx
  ON exclusion_rules (workspace_id, repository_id)
  WHERE type = 'min_lines' AND repository_id IS NOT NULL;
