-- upsert_subscription_free.sql
-- Inserts a free-plan subscription row for a newly-created workspace,
-- or does nothing if a row already exists (idempotent).
--
-- Called inside the workspace creation transaction (same tx as workspaces INSERT).
-- Rules §5.4.1, §4.7.1: atomic with the workspace row and audit log entry.
--
-- Parameters:
--   $1  workspace_id  UUID

INSERT INTO workspace_billing (workspace_id, plan, subscription_status)
VALUES ($1::uuid, 'free', 'active')
ON CONFLICT (workspace_id) DO NOTHING;
