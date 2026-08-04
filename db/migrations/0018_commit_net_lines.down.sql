DROP INDEX IF EXISTS commits_workspace_net_lines_idx;

ALTER TABLE commits
  DROP COLUMN IF EXISTS net_lines_changed;
