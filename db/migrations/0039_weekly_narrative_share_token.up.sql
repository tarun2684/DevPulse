-- 0039_weekly_narrative_share_token.up.sql
-- PRD Module 6.3 / Module 9.2 — Developer-controlled shareable narrative card.
--
-- Adds a share_token column to weekly_narrative_cache so developers can
-- optionally expose their weekly narrative as a public read-only link.
-- The token is a randomly generated UUID set by the developer via
-- POST /members/:membershipId/weekly-narrative/share.
-- The developer controls this entirely — the manager cannot set or revoke it.
--
-- Down: 0039_weekly_narrative_share_token.down.sql

-- Expand phase: add the nullable column.
ALTER TABLE weekly_narrative_cache
  ADD COLUMN share_token UUID;

-- Unique index so the public GET endpoint can look up by token efficiently.
-- WHERE share_token IS NOT NULL keeps the index sparse (most rows are null).
CREATE UNIQUE INDEX weekly_narrative_cache_share_token_uidx
  ON weekly_narrative_cache (share_token)
  WHERE share_token IS NOT NULL;
