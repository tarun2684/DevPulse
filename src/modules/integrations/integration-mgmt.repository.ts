/**
 * IntegrationMgmtRepository — SQL access for Module 11.5 admin endpoints.
 *
 * Rules:
 * §5.1.1  — all SQL in .sql files; no inline SQL strings.
 * §7.8    — maps SQL rows → domain types; no business logic.
 * §11.1.5 — token_ref is excluded from all row types here; it is never needed
 *            by admin read endpoints.
 */

import { readFileSync }        from 'node:fs';
import { fileURLToPath }       from 'node:url';
import { join, dirname }       from 'node:path';
import type { DatabaseClient } from '../../shared/db/types.js';
import type { WorkspaceId }    from '../../shared/types/branded.js';
import type { IntegrationId }  from './integrations.repository.js';

// ── SQL loader ────────────────────────────────────────────────────────────────

const __dir = dirname(fileURLToPath(import.meta.url));
const sql   = (dir: string, file: string) =>
  readFileSync(join(__dir, '../../../sql', dir, file), 'utf8');

const ADMIN_LIST_INTEGRATIONS           = sql('integrations', 'admin_list_integrations.sql');
const ADMIN_FIND_INTEGRATION            = sql('integrations', 'admin_find_integration.sql');
const LIST_WEBHOOK_HEALTH_FOR_INT       = sql('webhooks',     'list_webhook_health_for_integration.sql');
const LIST_WEBHOOK_FAILURES_FOR_INT     = sql('webhooks',     'list_webhook_failures_for_integration.sql');
const SET_UNMONITORED_BY_INTEGRATION    = sql('repositories', 'set_unmonitored_by_integration.sql');

// ── Row types ─────────────────────────────────────────────────────────────────

/** Integration row for admin list/detail — deliberately omits token_ref. */
export interface AdminIntegrationRow {
  id:                              string;
  workspace_id:                    string;
  platform:                        'github' | 'gitlab';
  scope:                           'org' | 'group' | 'personal';
  external_account_id:             string;
  external_account_name:           string;
  external_account_url:            string | null;
  avatar_url:                      string | null;
  token_type:                      'oauth' | 'pat';
  health:                          string;
  last_health_check_at:            Date | null;
  last_used_at:                    Date | null;
  disconnected_at:                 Date | null;
  installed_at:                    Date;
  updated_at:                      Date;
  count_of_monitored_repositories: string;   // bigint from COUNT — coerce to number in mapper
}

export interface WebhookHealthRow {
  webhook_id:           string;
  repository_id:        string;
  repository_name:      string;
  platform:             string;
  html_url:             string | null;
  registration_status:  string;
  delivery_health:      string;
  consecutive_failures: number;
  last_delivery_at:     Date | null;
  last_failure_at:      Date | null;
  last_attempt_at:      Date | null;
  retry_after:          Date | null;
  created_at:           Date;
  updated_at:           Date;
}

export interface WebhookFailureRow {
  id:                string;   // bigint as string from pg
  repository_id:     string;
  repository_name:   string;
  webhook_id:        string;
  failure_type:      string;
  platform_status:   number | null;
  error_message:     string;
  attempt_number:    number;
  platform_event_id: string | null;
  created_at:        Date;
}

// ── Repository ────────────────────────────────────────────────────────────────

export class IntegrationMgmtRepository {
  constructor(private readonly db: DatabaseClient) {}

  async listIntegrations(workspaceId: WorkspaceId): Promise<AdminIntegrationRow[]> {
    const { rows } = await this.db.query<AdminIntegrationRow>(
      ADMIN_LIST_INTEGRATIONS,
      [workspaceId],
    );
    return rows;
  }

  async findIntegration(
    integrationId: IntegrationId,
    workspaceId:   WorkspaceId,
  ): Promise<AdminIntegrationRow | null> {
    const { rows } = await this.db.query<AdminIntegrationRow>(
      ADMIN_FIND_INTEGRATION,
      [integrationId, workspaceId],
    );
    return rows[0] ?? null;
  }

  async listWebhookHealth(
    integrationId: IntegrationId,
    workspaceId:   WorkspaceId,
  ): Promise<WebhookHealthRow[]> {
    const { rows } = await this.db.query<WebhookHealthRow>(
      LIST_WEBHOOK_HEALTH_FOR_INT,
      [integrationId, workspaceId],
    );
    return rows;
  }

  async listWebhookFailures(params: {
    integrationId: IntegrationId;
    workspaceId:   WorkspaceId;
    cursorId:      bigint | null;
    pageSize:      number;
  }): Promise<WebhookFailureRow[]> {
    const { rows } = await this.db.query<WebhookFailureRow>(
      LIST_WEBHOOK_FAILURES_FOR_INT,
      [
        params.integrationId,
        params.workspaceId,
        params.cursorId !== null ? params.cursorId.toString() : null,
        params.pageSize,
      ],
    );
    return rows;
  }

  /**
   * Bulk-marks all monitored repos under this integration as unmonitored.
   * MUST be called inside a transaction (alongside audit log write).
   * Returns affected row count for audit metadata.
   */
  async setUnmonitoredByIntegration(
    integrationId: IntegrationId,
    workspaceId:   WorkspaceId,
    client:        DatabaseClient,
  ): Promise<number> {
    const { rows } = await client.query<{ affected_count: string }>(
      SET_UNMONITORED_BY_INTEGRATION,
      [integrationId, workspaceId],
    );
    return parseInt(rows[0]?.affected_count ?? '0', 10);
  }
}
