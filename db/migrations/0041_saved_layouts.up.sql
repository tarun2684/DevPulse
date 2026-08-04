-- =============================================================================
-- 0041_saved_layouts.up.sql
-- PRD Module 7.1 — KPI Dashboard: Saved Layouts
--
-- Managers can drag-and-drop widgets and save multiple named dashboard
-- configurations. Each layout stores a JSONB config describing widget
-- positions and visibility. One layout per user per workspace may be
-- flagged as default (is_default = true).
--
-- Growth plan only: the layouts service enforces the plan gate at the API
-- layer (Rules §8.4.8). This migration adds no plan column — plan enforcement
-- is runtime, not schema.
--
-- Layout config is validated at the application layer against the closed
-- WIDGET_KEYS whitelist (Rules §5.3.1 — user input chooses keys, never raw
-- SQL). The DB stores JSONB as-is after application validation.
--
-- Depends on: 0003_workspace_creation.up.sql (workspaces, users)
-- Down: 0041_saved_layouts.down.sql
-- =============================================================================

-- ---------------------------------------------------------------------------
-- saved_layouts
-- ---------------------------------------------------------------------------
CREATE TABLE saved_layouts (
  id            UUID          NOT NULL DEFAULT gen_random_uuid(),
  workspace_id  UUID          NOT NULL,
  user_id       UUID          NOT NULL,

  -- Human-readable name; unique per user per workspace (enforced below).
  name          TEXT          NOT NULL
                              CHECK (char_length(name) BETWEEN 1 AND 100),

  -- JSONB blob describing widget positions and which widgets are shown.
  -- Shape validated by LayoutConfigSchema (application layer) against the
  -- closed WIDGET_KEYS whitelist before insert/update.
  -- Minimum shape: { "widgets": [ { "key": "<WIDGET_KEY>", "position": { "col": int, "row": int, "w": int, "h": int }, "visible": bool } ] }
  config        JSONB         NOT NULL,

  -- At most one default layout per (workspace_id, user_id). The partial
  -- unique index below enforces this at the database level.
  is_default    BOOLEAN       NOT NULL DEFAULT false,

  created_at    TIMESTAMPTZ   NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ   NOT NULL DEFAULT now(),

  CONSTRAINT saved_layouts_pkey PRIMARY KEY (id),

  CONSTRAINT saved_layouts_workspace_fk
    FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE,

  CONSTRAINT saved_layouts_user_fk
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

-- One unique name per user per workspace.
CREATE UNIQUE INDEX saved_layouts_name_uidx
  ON saved_layouts (workspace_id, user_id, name);

-- At most one default per user per workspace.
-- Partial index: only rows where is_default = true participate in the
-- uniqueness check. When a new default is set, the service first clears any
-- existing default (unset_default_layout.sql) inside the same transaction.
CREATE UNIQUE INDEX saved_layouts_default_uidx
  ON saved_layouts (workspace_id, user_id)
  WHERE is_default = true;

-- Fast lookup of all layouts for a user in a workspace (GET /layouts).
CREATE INDEX saved_layouts_user_workspace_idx
  ON saved_layouts (workspace_id, user_id, created_at DESC);
