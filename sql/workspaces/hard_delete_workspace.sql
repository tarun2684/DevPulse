-- hard_delete_workspace.sql
-- Module 11.1 hard-delete worker: permanently delete a workspace row.
--
-- ON DELETE CASCADE on every child table FK propagates automatically:
--   memberships, consent_states, repositories, projects, project_members,
--   project_repos, exclusion_rules, holiday_calendar, webhook_registrations,
--   normalized_events, raw_events, backfill_jobs, metrics tables,
--   insight tables, report tables, notifications, sessions (workspace-scoped),
--   workspace_flags, workspace_billing, audit_log (kept 12 months — handled
--   by the separate audit_log.retention worker, not this DELETE).
--
-- Parameters:
--   $1  workspace_id  UUID
--
-- IMPORTANT: audit_log has workspace_id FK ON DELETE SET NULL (migration 0001),
-- so audit entries survive workspace hard-deletion for the audit retention period.
-- All other child tables use ON DELETE CASCADE.
--
-- Returns the deleted row for logging (may return nothing if already deleted).

DELETE FROM workspaces
WHERE  id     = $1::uuid
  AND  status = 'pending_delete'
RETURNING id, slug, name, deleted_at;
