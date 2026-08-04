-- 0054_transparency_mode.up.sql
-- Module 9.3: Transparency Mode (PRD §9.3)
--
-- Adds two new tables:
--
--   flag_notes              — developer-authored contextual notes on insights/anomalies.
--                             Private by default; developer may share with manager.
--
--   developer_item_status   — developer-side acknowledgment/dismissal state for insights
--                             and anomalies.  Separate from the manager-owned
--                             anomalies.acknowledged column so the two audiences can
--                             track their own read state independently.
--
-- Expand phase (Rules §6.4): additive only.  No existing tables altered.

-- ---------------------------------------------------------------------------
-- flag_notes
-- ---------------------------------------------------------------------------

CREATE TABLE flag_notes (
  id                  UUID        PRIMARY KEY DEFAULT gen_random_uuid(),

  -- Ownership: always the developer's own membership
  membership_id       UUID        NOT NULL REFERENCES memberships(id) ON DELETE CASCADE,

  -- Exactly one target reference (enforced by CHECK below)
  insight_id          UUID        REFERENCES insights(id)  ON DELETE CASCADE,
  anomaly_id          UUID        REFERENCES anomalies(id) ON DELETE CASCADE,

  body                TEXT        NOT NULL
                                  CHECK (char_length(body) BETWEEN 1 AND 2000),

  -- Developer can share the note with the manager.
  -- When true the note appears in Module 5.2 manager digest labeled "developer note".
  shared_with_manager BOOLEAN     NOT NULL DEFAULT FALSE,

  -- Soft delete (Rules §6.4 — no hard deletes on user-authored content in v1)
  deleted_at          TIMESTAMPTZ,

  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT now(),

  -- Exactly one of insight_id / anomaly_id must be non-null
  CONSTRAINT flag_notes_exactly_one_target
    CHECK (
      (insight_id IS NOT NULL AND anomaly_id IS NULL)
      OR
      (anomaly_id IS NOT NULL AND insight_id IS NULL)
    )
);

-- Primary lookup: developer's own non-deleted notes
CREATE INDEX flag_notes_membership_active_idx
  ON flag_notes (membership_id, created_at DESC)
  WHERE deleted_at IS NULL;

-- Join path from insight to its note (used in transparency response)
CREATE INDEX flag_notes_insight_active_idx
  ON flag_notes (insight_id)
  WHERE deleted_at IS NULL AND insight_id IS NOT NULL;

-- Join path from anomaly to its note
CREATE INDEX flag_notes_anomaly_active_idx
  ON flag_notes (anomaly_id)
  WHERE deleted_at IS NULL AND anomaly_id IS NOT NULL;

-- ---------------------------------------------------------------------------
-- developer_item_status
-- ---------------------------------------------------------------------------
-- Tracks whether the developer has acknowledged or dismissed an insight or
-- anomaly.  Decoupled from anomalies.acknowledged (that field belongs to the
-- manager/admin workflow via Module 8).
--
-- subject_type ∈ ('insight', 'anomaly')

CREATE TABLE developer_item_status (
  id            UUID        PRIMARY KEY DEFAULT gen_random_uuid(),

  membership_id UUID        NOT NULL REFERENCES memberships(id) ON DELETE CASCADE,

  item_type     TEXT        NOT NULL
                            CHECK (item_type IN ('insight', 'anomaly')),

  -- References either insights.id or anomalies.id depending on item_type.
  -- No FK declared — the item may be from different tables.  Application
  -- validates existence before upsert.
  item_id       UUID        NOT NULL,

  -- 'acknowledged' = developer has read/noted the item.
  -- 'dismissed'    = developer has explicitly hidden it from their view.
  status        TEXT        NOT NULL
                            CHECK (status IN ('acknowledged', 'dismissed')),

  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),

  UNIQUE (membership_id, item_type, item_id)
);

CREATE INDEX developer_item_status_membership_idx
  ON developer_item_status (membership_id, item_type);
