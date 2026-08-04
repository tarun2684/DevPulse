/**
 * ExclusionRulesRepository — reads and writes the exclusion_rules table.
 */

import type { DatabaseClient } from '../../shared/db/types.js';
import type { WorkspaceId, UserId } from '../../shared/types/branded.js';
import type { ExclusionRuleType } from './exclusion-rules.schemas.js';

export type ExclusionRuleId = string & { readonly __brand: 'ExclusionRuleId' };

export interface ExclusionRuleRow {
  id:            ExclusionRuleId;
  workspace_id:  WorkspaceId;
  repository_id: string | null;
  type:          ExclusionRuleType;
  value:         string;
  description:   string | null;
  created_by:    UserId;
  created_at:    Date;
}

export class ExclusionRulesRepository {
  constructor(private readonly db: DatabaseClient) {}

  async insert(
    input: {
      workspaceId:  WorkspaceId;
      repositoryId: string | null;
      type:         ExclusionRuleType;
      value:        string;
      description:  string | null;
      createdBy:    UserId;
    },
    tx: DatabaseClient,
  ): Promise<ExclusionRuleRow> {
    const { rows } = await tx.query<ExclusionRuleRow>(
      `INSERT INTO exclusion_rules (workspace_id, repository_id, type, value, description, created_by)
       VALUES ($1::uuid, $2::uuid, $3::text, $4::text, $5::text, $6::uuid)
       RETURNING id, workspace_id, repository_id, type, value, description, created_by, created_at`,
      [input.workspaceId, input.repositoryId, input.type, input.value, input.description, input.createdBy],
    );
    const row = rows[0];
    if (!row) throw new Error('insert_exclusion_rule returned no rows');
    return row;
  }

  async findById(id: ExclusionRuleId, workspaceId: WorkspaceId, client: DatabaseClient = this.db): Promise<ExclusionRuleRow | null> {
    const { rows } = await client.query<ExclusionRuleRow>(
      `SELECT id, workspace_id, repository_id, type, value, description, created_by, created_at
       FROM exclusion_rules WHERE id = $1::uuid AND workspace_id = $2::uuid`,
      [id, workspaceId],
    );
    return rows[0] ?? null;
  }

  async listForWorkspace(
    workspaceId:  WorkspaceId,
    typeFilter:   ExclusionRuleType | null,
    scopeFilter:  'global' | 'per_repo' | null,
    repoId:       string | null,
    client:       DatabaseClient = this.db,
  ): Promise<ExclusionRuleRow[]> {
    const { rows } = await client.query<ExclusionRuleRow>(
      `SELECT id, workspace_id, repository_id, type, value, description, created_by, created_at
       FROM exclusion_rules
       WHERE workspace_id = $1::uuid
         AND ($2::text IS NULL OR type = $2::text)
         AND (
           $3::text IS NULL
           OR ($3::text = 'global'   AND repository_id IS NULL)
           OR ($3::text = 'per_repo' AND repository_id IS NOT NULL
               AND ($4::uuid IS NULL OR repository_id = $4::uuid))
         )
       ORDER BY type, created_at ASC`,
      [workspaceId, typeFilter, scopeFilter, repoId],
    );
    return rows;
  }

  /**
   * Returns all rules effective for a specific repository:
   * global rules (repository_id IS NULL) + per-repo rules for this repo.
   * Used by the ingestion normalization worker (Module 2.5).
   */
  async listEffective(workspaceId: WorkspaceId, repositoryId: string, client: DatabaseClient = this.db): Promise<ExclusionRuleRow[]> {
    const { rows } = await client.query<ExclusionRuleRow>(
      `SELECT id, workspace_id, repository_id, type, value, description, created_by, created_at
       FROM exclusion_rules
       WHERE workspace_id = $1::uuid
         AND (repository_id IS NULL OR repository_id = $2::uuid)
       ORDER BY type, created_at ASC`,
      [workspaceId, repositoryId],
    );
    return rows;
  }

  async delete(id: ExclusionRuleId, workspaceId: WorkspaceId, tx: DatabaseClient): Promise<ExclusionRuleRow | null> {
    const { rows } = await tx.query<ExclusionRuleRow>(
      `DELETE FROM exclusion_rules WHERE id = $1::uuid AND workspace_id = $2::uuid
       RETURNING id, workspace_id, repository_id, type, value, description, created_by, created_at`,
      [id, workspaceId],
    );
    return rows[0] ?? null;
  }
}
