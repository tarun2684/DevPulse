---
name: project_module11_5_integration_mgmt
description: "Module 11.5 Integration Management — 5 SQL files, 4 TS files, 7 admin endpoints, implemented 2026-07-08"
metadata:
  type: project
---

## Module 11.5 — Integration Management (implemented 2026-07-08)

**No new tables.** Builds on `integrations` (M1.4), `repositories` (M1.5), `webhooks` + `webhook_failures` (M2.1).

**New SQL files:**
- `sql/integrations/admin_list_integrations.sql` — list with COUNT(monitored repos) via LEFT JOIN
- `sql/integrations/admin_find_integration.sql` — single row with monitored repo count
- `sql/webhooks/list_webhook_health_for_integration.sql` — per-repo webhook status
- `sql/webhooks/list_webhook_failures_for_integration.sql` — paginated failures (30-day, cursor on id DESC)
- `sql/repositories/set_unmonitored_by_integration.sql` — bulk monitored=false inside disconnect TX

**New TypeScript files:**
- `src/modules/integrations/integration-mgmt.schemas.ts`
- `src/modules/integrations/integration-mgmt.repository.ts`
- `src/modules/integrations/integration-mgmt.service.ts`
- `src/modules/integrations/integration-mgmt.controller.ts`

**OpenAPI:** 7 new paths + 12 new schemas + IntegrationManagement tag

**Endpoints (all admin-only):**
- GET /api/v1/workspaces/:id/integrations — list with count_of_monitored_repositories
- GET /api/v1/integrations/:id — full detail + webhook_health array (per repo)
- POST /api/v1/integrations/:id/reconnect — OAuth flow, only for health=token_expired
- POST /api/v1/integrations/:id/health-check — live check, returns updated summary
- DELETE /api/v1/integrations/:id — 4-step disconnect (see below)
- GET /api/v1/integrations/:id/webhook-health — per-repo webhook status
- GET /api/v1/integrations/:id/webhook-failures — paginated (cursor on id DESC bigint)

**Disconnect 4-step sequence (Rules §5.4.3):**
1. Pre-TX read — load row incl. token_ref (needed for vault.delete post-TX only)
2. TX: integrations.disconnect() + set_unmonitored_by_integration() + audit_log INSERT → COMMIT
3. Post-TX: webhooksService.deregisterAllForIntegration() (best-effort)
4. Post-TX: vault.delete(token_ref) (best-effort; orphans cleaned by maintenance job)

**Key security invariants:**
- token_ref NEVER in any response, log line, or audit metadata (Rules §11.1.5)
- secret_ref (webhook signing key) NEVER in any response
- SQL files for admin list/find intentionally exclude token_ref column
- Reconnect delegates to IntegrationsService.startReconnect (token_type=pat → 400)
- health-check delegates to IntegrationsService.checkHealth (token retrieved inside service)

**Why:**
- Rules §4.7.1: audit log in same TX as DB mutation (disconnect TX)
- Rules §5.4.3: vault delete + webhook deregister happen after TX commit
- Rules §5.1.1: all SQL in .sql files
- Rules §11.1.5: token_ref → vault indirection; never surface raw tokens

**How to apply:**
- When adding new integration admin features, keep token_ref out of all query SELECT lists in SQL files used for admin responses
- monitored_repos_unset count in disconnect response is for audit trail visibility; actual unmonitoring is done atomically in the disconnect TX
