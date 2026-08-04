-- =============================================================================
-- 0013_normalized_events.down.sql
-- Reverses 0013_normalized_events.up.sql.
--
-- Drop order respects FK dependencies (children before parents).
-- CASCADE handles index and constraint cleanup automatically.
--
-- WARNING: destroys all normalized ingestion data — commit metrics,
-- PR history, branch events, and unresolved author mappings.
-- =============================================================================

DROP TABLE IF EXISTS force_push_events   CASCADE;
DROP TABLE IF EXISTS tag_events          CASCADE;
DROP TABLE IF EXISTS branch_events       CASCADE;
DROP TABLE IF EXISTS pr_comments         CASCADE;
DROP TABLE IF EXISTS pr_reviews          CASCADE;
DROP TABLE IF EXISTS pull_requests       CASCADE;
DROP TABLE IF EXISTS commit_issue_refs   CASCADE;
DROP TABLE IF EXISTS commits             CASCADE;
DROP TABLE IF EXISTS unresolved_authors  CASCADE;
DROP TABLE IF EXISTS normalized_events   CASCADE;
