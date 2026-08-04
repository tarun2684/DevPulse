-- Migration 0017: Commit Classification Engine (PRD §2.6)
-- Creates prompt_templates and message_quality_cache tables.
-- The commits table already has classification columns (migration 0013).

-- ---------------------------------------------------------------------------
-- prompt_templates: versioned prompts loaded at runtime, no inline literals
-- ---------------------------------------------------------------------------
CREATE TABLE prompt_templates (
  id         UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  key        TEXT        NOT NULL,          -- 'commit_classify'
  version    INT         NOT NULL,
  body       TEXT        NOT NULL,
  active     BOOLEAN     NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (key, version)
);

CREATE INDEX prompt_templates_key_active_idx
  ON prompt_templates (key, active)
  WHERE active = TRUE;

-- ---------------------------------------------------------------------------
-- message_quality_cache: de-duplicate LLM calls for identical commit messages
-- ---------------------------------------------------------------------------
CREATE TABLE message_quality_cache (
  message_hash       TEXT        PRIMARY KEY,   -- SHA-256 hex of the commit message
  intent_tag         TEXT        NOT NULL
    CHECK (intent_tag IN ('feature','bugfix','refactor','test','docs','chore','unclassified')),
  intent_confidence  REAL        NOT NULL CHECK (intent_confidence BETWEEN 0.0 AND 1.0),
  model_version      TEXT        NOT NULL,      -- opaque provider model identifier
  prompt_version     INT         NOT NULL,      -- prompt_templates.version used
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_used_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Seed the initial classification prompt (version 1)
INSERT INTO prompt_templates (key, version, body, active) VALUES (
  'commit_classify',
  1,
  'You are a commit classification assistant. Given a git commit message, classify the commit into exactly one of the following categories: feature, bugfix, refactor, test, docs, chore.

Respond with a JSON object containing:
- "tag": one of ["feature","bugfix","refactor","test","docs","chore"]
- "confidence": a float between 0.0 and 1.0 indicating classification certainty

Rules:
- "feature": adds new user-facing or API functionality
- "bugfix": corrects a defect, crash, error, or incorrect behaviour
- "refactor": restructures existing code without changing external behaviour
- "test": adds or modifies tests, test fixtures, or test configuration
- "docs": changes documentation, comments, README, or changelogs only
- "chore": build scripts, dependencies, CI, tooling, version bumps, or anything else

If the message is ambiguous, choose the most likely category and set confidence below 0.6.
If the message is very short (under 10 characters) or uninformative, set confidence below 0.4.

Commit message:
"""
{{message}}
"""',
  TRUE
);
