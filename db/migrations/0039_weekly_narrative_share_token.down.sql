-- 0039_weekly_narrative_share_token.down.sql
-- Reverses 0039_weekly_narrative_share_token.up.sql

DROP INDEX IF EXISTS weekly_narrative_cache_share_token_uidx;

ALTER TABLE weekly_narrative_cache
  DROP COLUMN IF EXISTS share_token;
