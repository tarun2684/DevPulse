/**
 * RepositoriesRepository — reads and writes the repositories table.
 * No business logic; only DB↔domain mapping (Rules §7.8).
 */

import type { DatabaseClient } from '../../shared/db/types.js';
import type { WorkspaceId }    from '../../shared/types/branded.js';
import type { IntegrationId }  from '../integrations/integrations.repository.js';

export type RepositoryId = string & { readonly __brand: 'RepositoryId' };

export interface RepositoryRow {
  id:                    RepositoryId;
  workspace_id:          WorkspaceId;
  integration_id:        IntegrationId;
  platform:              'github' | 'gitlab';
  external_id:           string;
  name:                  string;
  description:           string | null;
  default_branch:        string | null;
  html_url:              string | null;
  is_archived:           boolean;
  is_fork:               boolean;
  is_private:            boolean;
  monitored:             boolean;
  unmonitored_at:        Date | null;
  last_sync_at:          Date | null;
  health:                'healthy' | 'degraded' | 'failed';
  created_at:            Date;
  updated_at:            Date;
  // Extended fields from joins (optional)
  integration_account_name?: string;
  integration_health?:        string;
}

export interface BulkUpsertInput {
  workspaceId:     WorkspaceId;
  integrationId:   IntegrationId;
  platform:        'github' | 'gitlab';
  externalIds:     string[];
  names:           string[];
  descriptions:    (string | null)[];
  defaultBranches: (string | null)[];
  htmlUrls:        (string | null)[];
  isArchived:      boolean[];
  isFork:          boolean[];
  isPrivate:       boolean[];
}

export interface ListFilters {
  monitoredFilter?:     boolean;
  includeArchived?:     boolean;
  nameSearch?:          string;
  includeDisconnected?: boolean;
  cursorName?:          string;
  cursorId?:            RepositoryId;
  pageSize?:            number;
}

export class RepositoriesRepository {
  constructor(private readonly db: DatabaseClient) {}

  /**
   * Bulk upsert — single statement, never overwrites `monitored` column.
   * Returns the full set of upserted rows.
   */
  async bulkUpsert(input: BulkUpsertInput, tx: DatabaseClient): Promise<RepositoryRow[]> {
    if (input.externalIds.length === 0) return [];

    const { rows } = await tx.query<RepositoryRow>(
      `INSERT INTO repositories (
         workspace_id, integration_id, platform,
         external_id, name, description, default_branch, html_url,
         is_archived, is_fork, is_private, last_sync_at, updated_at
       )
       SELECT $1::uuid, $2::uuid, $3::text,
              unnest($4::text[]),
              unnest($5::text[]),
              unnest($6::text[]),
              unnest($7::text[]),
              unnest($8::text[]),
              unnest($9::boolean[]),
              unnest($10::boolean[]),
              unnest($11::boolean[]),
              now(), now()
       ON CONFLICT (integration_id, external_id) DO UPDATE
         SET name           = EXCLUDED.name,
             description    = EXCLUDED.description,
             default_branch = EXCLUDED.default_branch,
             html_url       = EXCLUDED.html_url,
             is_archived    = EXCLUDED.is_archived,
             is_fork        = EXCLUDED.is_fork,
             is_private     = EXCLUDED.is_private,
             last_sync_at   = now(),
             updated_at     = now()
       RETURNING id, workspace_id, integration_id, platform, external_id, name,
                 description, default_branch, html_url, is_archived, is_fork, is_private,
                 monitored, unmonitored_at, last_sync_at, health, created_at, updated_at`,
      [
        input.workspaceId, input.integrationId, input.platform,
        input.externalIds, input.names, input.descriptions, input.defaultBranches,
        input.htmlUrls, input.isArchived, input.isFork, input.isPrivate,
      ],
    );
    return rows;
  }

  async findById(id: RepositoryId, workspaceId: WorkspaceId, client: DatabaseClient = this.db): Promise<RepositoryRow | null> {
    const { rows } = await client.query<RepositoryRow>(
      `SELECT r.id, r.workspace_id, r.integration_id, r.platform, r.external_id,
              r.name, r.description, r.default_branch, r.html_url,
              r.is_archived, r.is_fork, r.is_private,
              r.monitored, r.unmonitored_at, r.last_sync_at, r.health,
              r.created_at, r.updated_at,
              i.external_account_name AS integration_account_name
       FROM repositories r
       INNER JOIN integrations i ON i.id = r.integration_id
       WHERE r.id = $1::uuid AND r.workspace_id = $2::uuid`,
      [id, workspaceId],
    );
    return rows[0] ?? null;
  }

  async listForIntegration(
    integrationId: IntegrationId,
    workspaceId:   WorkspaceId,
    filters:       ListFilters,
    client:        DatabaseClient = this.db,
  ): Promise<RepositoryRow[]> {
    const { rows } = await client.query<RepositoryRow>(
      `SELECT id, workspace_id, integration_id, platform, external_id, name,
              description, default_branch, html_url, is_archived, is_fork, is_private,
              monitored, unmonitored_at, last_sync_at, health, created_at, updated_at
       FROM repositories
       WHERE integration_id = $1::uuid
         AND workspace_id   = $2::uuid
         AND ($3::boolean IS NULL OR monitored = $3::boolean)
         AND ($4::boolean IS NULL OR $4 = TRUE OR is_archived = FALSE)
         AND ($5::text IS NULL OR name ILIKE '%' || $5::text || '%')
         AND ($6::text IS NULL OR $7::uuid IS NULL
              OR (name, id) > ($6::text, $7::uuid))
       ORDER BY name ASC, id ASC
       LIMIT LEAST($8::integer, 200)`,
      [
        integrationId, workspaceId,
        filters.monitoredFilter ?? null,
        filters.includeArchived !== false ? null : false,
        filters.nameSearch ?? null,
        filters.cursorName ?? null,
        filters.cursorId   ?? null,
        filters.pageSize   ?? 50,
      ],
    );
    return rows;
  }

  async listForWorkspace(
    workspaceId: WorkspaceId,
    filters:     ListFilters & { platform?: 'github' | 'gitlab' },
    client:      DatabaseClient = this.db,
  ): Promise<RepositoryRow[]> {
    const { rows } = await client.query<RepositoryRow>(
      `SELECT r.id, r.workspace_id, r.integration_id, r.platform, r.external_id,
              r.name, r.description, r.default_branch, r.html_url,
              r.is_archived, r.is_fork, r.is_private,
              r.monitored, r.unmonitored_at, r.last_sync_at, r.health,
              r.created_at, r.updated_at,
              i.external_account_name AS integration_account_name,
              i.health                AS integration_health
       FROM repositories r
       INNER JOIN integrations i ON i.id = r.integration_id
       WHERE r.workspace_id      = $1::uuid
         AND ($2::text IS NULL   OR r.platform  = $2::text)
         AND ($3::boolean IS NULL OR r.monitored = $3::boolean)
         AND ($4::boolean IS NULL OR $4 = TRUE   OR r.is_archived = FALSE)
         AND ($5::text IS NULL   OR r.name ILIKE '%' || $5::text || '%')
         AND ($6::boolean IS TRUE OR i.disconnected_at IS NULL)
         AND ($7::text IS NULL   OR $8::uuid IS NULL
              OR (r.name, r.id) > ($7::text, $8::uuid))
       ORDER BY r.platform, r.name ASC, r.id ASC
       LIMIT LEAST($9::integer, 200)`,
      [
        workspaceId,
        (filters as { platform?: string }).platform ?? null,
        filters.monitoredFilter ?? null,
        filters.includeArchived !== false ? null : false,
        filters.nameSearch ?? null,
        filters.includeDisconnected ? true : false,
        filters.cursorName ?? null,
        filters.cursorId   ?? null,
        filters.pageSize   ?? 50,
      ],
    );
    return rows;
  }

  /** Updates monitored flag. Called inside transaction with audit write. */
  async setMonitored(
    id:          RepositoryId,
    workspaceId: WorkspaceId,
    monitored:   boolean,
    tx:          DatabaseClient,
  ): Promise<RepositoryRow | null> {
    const { rows } = await tx.query<RepositoryRow>(
      `UPDATE repositories
       SET monitored      = $3::boolean,
           unmonitored_at = CASE WHEN $3::boolean = FALSE THEN now() ELSE NULL END,
           updated_at     = now()
       WHERE id           = $1::uuid
         AND workspace_id = $2::uuid
       RETURNING id, workspace_id, integration_id, platform, external_id, name,
                 description, default_branch, html_url, is_archived, is_fork, is_private,
                 monitored, unmonitored_at, last_sync_at, health, created_at, updated_at`,
      [id, workspaceId, monitored],
    );
    return rows[0] ?? null;
  }

  /**
   * Looks up a repository by its DevPulse UUID (not external_id).
   * Used by the webhook receiver to resolve repository + workspace context
   * from the repositoryId embedded in the delivery URL.
   * Returns null when not found (receiver should return 401 to prevent enumeration).
   */
  async findByExternalId(id: RepositoryId, client: DatabaseClient = this.db): Promise<RepositoryRow | null> {
    const { rows } = await client.query<RepositoryRow>(
      `SELECT r.id, r.workspace_id, r.integration_id, r.platform, r.external_id,
              r.name, r.description, r.default_branch, r.html_url,
              r.is_archived, r.is_fork, r.is_private,
              r.monitored, r.unmonitored_at, r.last_sync_at, r.health,
              r.created_at, r.updated_at
       FROM repositories r
       WHERE r.id = $1::uuid AND r.monitored = TRUE
       LIMIT 1`,
      [id],
    );
    return rows[0] ?? null;
  }

  /** Count monitored repos for plan-limit enforcement. */
  async countMonitored(workspaceId: WorkspaceId, client: DatabaseClient = this.db): Promise<number> {
    const { rows } = await client.query<{ monitored_count: number }>(
      `SELECT COUNT(*)::integer AS monitored_count
       FROM repositories r
       INNER JOIN integrations i ON i.id = r.integration_id
       WHERE r.workspace_id  = $1::uuid
         AND r.monitored     = TRUE
         AND i.disconnected_at IS NULL`,
      [workspaceId],
    );
    return rows[0]?.monitored_count ?? 0;
  }
}
