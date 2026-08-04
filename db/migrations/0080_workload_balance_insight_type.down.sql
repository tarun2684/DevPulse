-- Migration 0080 DOWN: revert insights.type CHECK to pre-0080 set.
-- Also removes the workload_balance prompt template seed row.
--
-- Any workload_balance insight rows written after the UP migration are NOT
-- deleted here (retain for audit); the CHECK simply stops accepting new ones.
-- If you need a clean slate, truncate insights WHERE type='workload_balance'
-- manually before running this down migration.

ALTER TABLE insights
  DROP CONSTRAINT IF EXISTS insights_type_check;

ALTER TABLE insights
  ADD CONSTRAINT insights_type_check
    CHECK (type IN (
      'recognition',
      'flag',
      'suggestion',
      'anomaly'
    ));

DELETE FROM prompt_templates
  WHERE key = 'workload_balance' AND version = 1;
