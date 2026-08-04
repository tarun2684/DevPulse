/**
 * IntegrationsRepository — reads and writes the integrations table.
 * token_ref is included on rows returned by this repository but MUST NOT
 * be forwarded to any API response (serialised out in the service layer).
 */

import type { DatabaseClient } from '../../shared/db/types.js';
import type { WorkspaceId }    from '../../shared/types/branded.js';
import type { Health }         from './integrations.schemas.js';

export type IntegrationId = string & { readonly __brand: 'IntegrationId' };

export interface IntegrationRow {
  id:                   IntegrationId;
  workspace_id:         WorkspaceId;
  platform:             'github' | 'gitlab';
  scope:                'org' | 'group' | 'personal';
  external_account_id:  string;
  external_account_name: string;
  external_account_url: string | null;
  avatar_url:           string | null;
  token_ref:            string;           // vault path — INTERNAL, never exposed to API
  token_type:           'oauth' | 'pat';
  health:               Health;
  last_health_check_at: Date | null;
  last_used_at:         Date | null;
  disconnected_at:      Date | null;
  installed_at:         Date;
  updated_at:           Date;
}

export class IntegrationsRepository {
  constructor(private readonly db: DatabaseClient) {}

  /** Insert a new integration (inside transaction alongside audit_log). */
  async insert(
    input: {
      id:                  IntegrationId;
      workspaceId:         WorkspaceId;
      platform:            'github' | 'gitlab';
      scope:               'org' | 'group' | 'personal';
      externalAccountId:   string;
      externalAccountName: string;
      externalAccountUrl:  string | null;
      avatarUrl:           string | null;
      tokenRef:            string;
      tokenType:           'oauth' | 'pat';
    },
    tx: DatabaseClient,
  ): Promise<IntegrationRow> {
    const { rows } = await tx.query<IntegrationRow>(
      `INSERT INTO integrations (
         id, workspace_id, platform, scope,
         external_account_id, external_account_name, external_account_url, avatar_url,
         token_ref, token_type, health, last_used_at
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'connected',now())
       RETURNING id, workspace_id, platform, scope,
                 external_account_id, external_account_name, external_account_url, avatar_url,
                 token_ref, token_type, health,
                 last_health_check_at, last_used_at, disconnected_at, installed_at, updated_at`,
      [
        input.id, input.workspaceId, input.platform, input.scope,
        input.externalAccountId, input.externalAccountName,
        input.externalAccountUrl, input.avatarUrl,
        input.tokenRef, input.tokenType,
      ],
    );
    const row = rows[0];
    if (!row) throw new Error('insert_integration returned no rows');
    return row;
  }

  /** Find by ID scoped to workspace. Returns regardless of disconnected_at. */
  async findById(id: IntegrationId, workspaceId: WorkspaceId, client: DatabaseClient = this.db): Promise<IntegrationRow | null> {
    const { rows } = await client.query<IntegrationRow>(
      `SELECT id, workspace_id, platform, scope,
              external_account_id, external_account_name, external_account_url, avatar_url,
              token_ref, token_type, health,
              last_health_check_at, last_used_at, disconnected_at, installed_at, updated_at
       FROM integrations
       WHERE id = $1::uuid AND workspace_id = $2::uuid`,
      [id, workspaceId],
    );
    return rows[0] ?? null;
  }

  /** List all integrations for a workspace (including disconnected for history). */
  async listForWorkspace(workspaceId: WorkspaceId, client: DatabaseClient = this.db): Promise<IntegrationRow[]> {
    const { rows } = await client.query<IntegrationRow>(
      `SELECT id, workspace_id, platform, scope,
              external_account_id, external_account_name, external_account_url, avatar_url,
              token_ref, token_type, health,
              last_health_check_at, last_used_at, disconnected_at, installed_at, updated_at
       FROM integrations
       WHERE workspace_id = $1::uuid
       ORDER BY installed_at ASC`,
      [workspaceId],
    );
    return rows;
  }

  /** Update health badge. Called inside transaction with audit write. */
  async updateHealth(
    id:        IntegrationId,
    health:    Health,
    lastUsedAt: Date | null,
    tx:        DatabaseClient,
  ): Promise<IntegrationRow | null> {
    const { rows } = await tx.query<IntegrationRow>(
      `UPDATE integrations
       SET health               = $2::text,
           last_health_check_at = now(),
           last_used_at         = COALESCE($3::timestamptz, last_used_at),
           updated_at           = now()
       WHERE id             = $1::uuid
         AND disconnected_at IS NULL
       RETURNING id, workspace_id, platform, scope,
                 external_account_id, external_account_name, external_account_url, avatar_url,
                 token_ref, token_type, health,
                 last_health_check_at, last_used_at, disconnected_at, installed_at, updated_at`,
      [id, health, lastUsedAt],
    );
    return rows[0] ?? null;
  }

  /** Reset health to 'connected' and touch timestamps after a successful re-auth. */
  async confirmReconnect(id: IntegrationId, tx: DatabaseClient): Promise<IntegrationRow | null> {
    const { rows } = await tx.query<IntegrationRow>(
      `UPDATE integrations
       SET health               = 'connected',
           last_health_check_at = now(),
           last_used_at         = now(),
           updated_at           = now()
       WHERE id             = $1::uuid
         AND disconnected_at IS NULL
       RETURNING id, workspace_id, platform, scope,
                 external_account_id, external_account_name, external_account_url, avatar_url,
                 token_ref, token_type, health,
                 last_health_check_at, last_used_at, disconnected_at, installed_at, updated_at`,
      [id],
    );
    return rows[0] ?? null;
  }

  /** Soft-delete. Data retained per PRD §1.4. */
  async disconnect(id: IntegrationId, workspaceId: WorkspaceId, tx: DatabaseClient): Promise<IntegrationRow | null> {
    const { rows } = await tx.query<IntegrationRow>(
      `UPDATE integrations
       SET health          = 'disconnected',
           disconnected_at = now(),
           updated_at      = now()
       WHERE id             = $1::uuid
         AND workspace_id   = $2::uuid
         AND disconnected_at IS NULL
       RETURNING id, workspace_id, platform, scope,
                 external_account_id, external_account_name, external_account_url, avatar_url,
                 token_ref, token_type, health,
                 last_health_check_at, last_used_at, disconnected_at, installed_at, updated_at`,
      [id, workspaceId],
    );
    return rows[0] ?? null;
  }

  /** Returns integrations due for a health check (used by background job). */
  async listDueHealthCheck(staleMinutes: number, batchLimit: number, client: DatabaseClient = this.db): Promise<IntegrationRow[]> {
    const { rows } = await client.query<IntegrationRow>(
      `SELECT id, workspace_id, platform, scope,
              external_account_id, external_account_name, external_account_url, avatar_url,
              token_ref, token_type, health,
              last_health_check_at, last_used_at, disconnected_at, installed_at, updated_at
       FROM integrations
       WHERE disconnected_at IS NULL
         AND (last_health_check_at IS NULL
              OR last_health_check_at < now() - ($1::integer * INTERVAL '1 minute'))
       ORDER BY last_health_check_at NULLS FIRST
       LIMIT $2::integer`,
      [staleMinutes, batchLimit],
    );
    return rows;
  }
}
