/**
 * ExclusionRulesService — orchestrates exclusion rule lifecycle.
 *
 * Rules enforced:
 * §4.7.1  Every mutating operation writes audit_log in the same transaction.
 * §5.6.5  Type is a TEXT + CHECK closed set; min_lines uniqueness enforced by DB.
 * No ConsentGuard — exclusion rules are workspace configuration, not
 * individual developer metrics.
 *
 * Module 2.5 integration:
 *   getEffectiveRules() loads global + per-repo rules for a single repository.
 *   The normalization worker calls this once per batch and wraps the result
 *   in an ExclusionMatcher instance.
 */

import { AppError }                        from '../../shared/errors/codes.js';
import type { DatabaseTransaction }        from '../../shared/db/types.js';
import type { WorkspaceId, UserId }        from '../../shared/types/branded.js';
import type {
  ExclusionRulesRepository,
  ExclusionRuleRow,
  ExclusionRuleId,
} from './exclusion-rules.repository.js';
import type { AuditRepository }            from '../audit/audit.repository.js';
import type {
  CreateExclusionRuleBody,
  ExclusionRuleResponse,
  ListExclusionRulesQuery,
} from './exclusion-rules.schemas.js';

export class ExclusionRulesService {
  constructor(
    private readonly rulesRepo:    ExclusionRulesRepository,
    private readonly auditRepo:    AuditRepository,
    private readonly withTx:       DatabaseTransaction,
  ) {}

  // ──────────────────────────────────────────────────────────────────────────
  // Create
  // ──────────────────────────────────────────────────────────────────────────

  /**
   * Creates a new exclusion rule.
   * For min_lines rules, the DB unique index prevents duplicates per scope;
   * a Postgres 23505 error is mapped to EXCLUSION_RULE_CONFLICT.
   *
   * @example global path rule
   * await service.create(wsId, userId, { type: 'path', value: 'package-lock.json' });
   *
   * @example per-repo extension rule
   * await service.create(wsId, userId, {
   *   type: 'extension', value: '.lock', repository_id: repoId
   * });
   *
   * @example global min_lines threshold
   * await service.create(wsId, userId, { type: 'min_lines', value: '5' });
   */
  async create(
    workspaceId: WorkspaceId,
    actorUserId: UserId,
    body:        CreateExclusionRuleBody,
  ): Promise<ExclusionRuleResponse> {
    return this.withTx(async (tx) => {
      let row: ExclusionRuleRow;
      try {
        row = await this.rulesRepo.insert(
          {
            workspaceId,
            repositoryId: body.repository_id ?? null,
            type:         body.type,
            value:        body.value,
            description:  body.description ?? null,
            createdBy:    actorUserId,
          },
          tx,
        );
      } catch (err: unknown) {
        // 23505 = unique_violation (min_lines conflict per scope)
        if ((err as { code?: string }).code === '23505') {
          throw new AppError('EXCLUSION_RULE_CONFLICT', {
            type:  body.type,
            scope: body.repository_id ? 'per_repo' : 'global',
          });
        }
        throw err;
      }

      await this.auditRepo.insert(
        {
          workspaceId,
          actorUserId,
          actionType:  'exclusion_rule.created',
          targetType:  'exclusion_rule',
          targetId:    row.id,
          priorState:  null,
          newState:    {
            type:          row.type,
            value:         row.value,
            scope:         row.repository_id ? 'per_repo' : 'global',
            repository_id: row.repository_id,
          },
          metadata: {},
        },
        tx,
      );

      return this.#toResponse(row);
    });
  }

  // ──────────────────────────────────────────────────────────────────────────
  // Read
  // ──────────────────────────────────────────────────────────────────────────

  async list(
    workspaceId: WorkspaceId,
    query:       ListExclusionRulesQuery,
  ): Promise<ExclusionRuleResponse[]> {
    const rows = await this.rulesRepo.listForWorkspace(
      workspaceId,
      query.type         ?? null,
      query.scope        ?? null,
      query.repository_id ?? null,
    );
    return rows.map(r => this.#toResponse(r));
  }

  /**
   * Returns all rules effective for a specific repository:
   * global rules + per-repo rules for that repository.
   *
   * This is the primary read method for the Module 2.5 normalization worker:
   *   const rules   = await service.getEffectiveRules(wsId, repoId);
   *   const matcher = new ExclusionMatcher(rules);
   */
  async getEffectiveRules(
    workspaceId:  WorkspaceId,
    repositoryId: string,
  ): Promise<ExclusionRuleRow[]> {
    return this.rulesRepo.listEffective(workspaceId, repositoryId);
  }

  // ──────────────────────────────────────────────────────────────────────────
  // Delete
  // ──────────────────────────────────────────────────────────────────────────

  /**
   * Deletes an exclusion rule.
   * Deletion is forward-only: already-ingested data is NOT reprocessed.
   *
   * @example
   * await service.delete(ruleId, wsId, actorUserId);
   */
  async delete(
    ruleId:      ExclusionRuleId,
    workspaceId: WorkspaceId,
    actorUserId: UserId,
  ): Promise<void> {
    const existing = await this.rulesRepo.findById(ruleId, workspaceId);
    if (!existing) throw new AppError('EXCLUSION_RULE_NOT_FOUND');

    await this.withTx(async (tx) => {
      await this.rulesRepo.delete(ruleId, workspaceId, tx);

      await this.auditRepo.insert(
        {
          workspaceId,
          actorUserId,
          actionType:  'exclusion_rule.deleted',
          targetType:  'exclusion_rule',
          targetId:    ruleId,
          priorState:  {
            type:          existing.type,
            value:         existing.value,
            scope:         existing.repository_id ? 'per_repo' : 'global',
            repository_id: existing.repository_id,
          },
          newState:  null,
          metadata:  {},
        },
        tx,
      );
    });
  }

  // ──────────────────────────────────────────────────────────────────────────
  // Private helpers
  // ──────────────────────────────────────────────────────────────────────────

  #toResponse(row: ExclusionRuleRow): ExclusionRuleResponse {
    return {
      id:            row.id as string,
      workspace_id:  row.workspace_id as string,
      repository_id: row.repository_id,
      type:          row.type,
      value:         row.value,
      description:   row.description,
      created_by:    row.created_by as string,
      created_at:    row.created_at.toISOString(),
      scope:         row.repository_id ? 'per_repo' : 'global',
    };
  }
}
