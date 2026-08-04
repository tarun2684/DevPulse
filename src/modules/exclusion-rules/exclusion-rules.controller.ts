/**
 * ExclusionRules controller — route handlers for PRD Module 1.8.
 *
 * Route map (all under /api/v1):
 *   POST   /workspaces/:wsId/exclusion-rules                   createRule (admin)
 *   GET    /workspaces/:wsId/exclusion-rules                   listRules  (admin)
 *   DELETE /exclusion-rules/:ruleId                            deleteRule (admin)
 *   GET    /workspaces/:wsId/exclusion-rules/effective          effective  (admin)
 *
 * No ConsentGuard — exclusion rules are workspace configuration, not
 * individual developer data.
 *
 * Rules §8.3.1 — every request validated with Zod at this boundary.
 */

import { z }                              from 'zod';
import { AppError, buildErrorEnvelope }   from '../../shared/errors/codes.js';
import type { Request, Response }         from '../http/types.js';
import type { ExclusionRulesService }     from './exclusion-rules.service.js';
import type { ExclusionRuleId }           from './exclusion-rules.repository.js';
import type { WorkspaceId, UserId }       from '../../shared/types/branded.js';
import {
  CreateExclusionRuleBodySchema,
  ListExclusionRulesQuerySchema,
  EffectiveRulesQuerySchema,
} from './exclusion-rules.schemas.js';

const WorkspaceIdParam = z.object({ workspaceId: z.string().uuid() });
const RuleIdParam      = z.object({ ruleId:      z.string().uuid() });

// ---------------------------------------------------------------------------
// POST /workspaces/:wsId/exclusion-rules
// ---------------------------------------------------------------------------

/**
 * @openapi POST /api/v1/workspaces/{workspaceId}/exclusion-rules
 * Creates one exclusion rule.  The type determines value validation:
 *   path       → any non-empty string (glob pattern)
 *   extension  → must start with a dot, e.g. ".lock"
 *   min_lines  → positive integer string, e.g. "5"
 *
 * @example global path rule (lock file)
 * { "type": "path", "value": "package-lock.json", "description": "npm lock file" }
 *
 * @example global extension rule
 * { "type": "extension", "value": ".pb.go", "description": "Protobuf generated" }
 *
 * @example per-repo min_lines threshold
 * { "type": "min_lines", "value": "10", "repository_id": "uuid" }
 */
export async function createRule(req: Request, res: Response, service: ExclusionRulesService): Promise<void> {
  const { workspaceId } = WorkspaceIdParam.parse(req.params);
  const body            = CreateExclusionRuleBodySchema.parse(req.body);
  const actorUserId     = req.user.userId as UserId;
  const result = await service.create(workspaceId as WorkspaceId, actorUserId, body);
  res.status(201).json(result);
}

// ---------------------------------------------------------------------------
// GET /workspaces/:wsId/exclusion-rules
// ---------------------------------------------------------------------------

/**
 * @openapi GET /api/v1/workspaces/{workspaceId}/exclusion-rules
 * Lists exclusion rules with optional filters.
 *
 * @example all rules
 * GET /api/v1/workspaces/ws-uuid/exclusion-rules
 *
 * @example global path rules only
 * GET /api/v1/workspaces/ws-uuid/exclusion-rules?type=path&scope=global
 *
 * @example per-repo rules for a specific repository
 * GET /api/v1/workspaces/ws-uuid/exclusion-rules?scope=per_repo&repository_id=repo-uuid
 */
export async function listRules(req: Request, res: Response, service: ExclusionRulesService): Promise<void> {
  const { workspaceId } = WorkspaceIdParam.parse(req.params);
  const query           = ListExclusionRulesQuerySchema.parse(req.query);
  const items = await service.list(workspaceId as WorkspaceId, query);
  res.status(200).json({ items });
}

// ---------------------------------------------------------------------------
// DELETE /exclusion-rules/:ruleId
// ---------------------------------------------------------------------------

/**
 * @openapi DELETE /api/v1/exclusion-rules/{ruleId}
 * Deletes an exclusion rule.  Returns 204 on success.
 * Deletion is forward-only — already-ingested data is not reprocessed.
 */
export async function deleteRule(req: Request, res: Response, service: ExclusionRulesService): Promise<void> {
  const { ruleId }  = RuleIdParam.parse(req.params);
  const workspaceId = req.activeMembership.workspaceId as WorkspaceId;
  const actorUserId = req.user.userId as UserId;
  await service.delete(ruleId as ExclusionRuleId, workspaceId, actorUserId);
  res.status(204).end();
}

// ---------------------------------------------------------------------------
// GET /workspaces/:wsId/exclusion-rules/effective?repository_id=:repoId
// ---------------------------------------------------------------------------

/**
 * @openapi GET /api/v1/workspaces/{workspaceId}/exclusion-rules/effective
 * Returns all rules that are effective for a specific repository:
 * global rules + per-repo rules for that repository.
 * Useful for admin preview and the ingestion worker during dry-run testing.
 *
 * @example
 * GET /api/v1/workspaces/ws-uuid/exclusion-rules/effective?repository_id=repo-uuid
 */
export async function listEffectiveRules(req: Request, res: Response, service: ExclusionRulesService): Promise<void> {
  const { workspaceId } = WorkspaceIdParam.parse(req.params);
  const { repository_id } = EffectiveRulesQuerySchema.parse(req.query);
  const rows  = await service.getEffectiveRules(workspaceId as WorkspaceId, repository_id);
  // Map to response shape inline (service returns raw rows for ingestion efficiency)
  const items = rows.map(r => ({
    id:            r.id,
    workspace_id:  r.workspace_id,
    repository_id: r.repository_id,
    type:          r.type,
    value:         r.value,
    description:   r.description,
    created_by:    r.created_by,
    created_at:    r.created_at.toISOString(),
    scope:         r.repository_id ? 'per_repo' : 'global',
  }));
  res.status(200).json({ items });
}

// ---------------------------------------------------------------------------
// Error handler
// ---------------------------------------------------------------------------

export function exclusionRulesErrorHandler(err: unknown, req: Request, res: Response): void {
  const cid = (req.headers?.['x-correlation-id'] as string) ?? 'unknown';
  if (err instanceof AppError) { res.status(err.status).json(buildErrorEnvelope(err, cid)); return; }
  if (err instanceof z.ZodError) { res.status(400).json(buildErrorEnvelope(new AppError('VALIDATION_ERROR', { issues: err.issues }), cid)); return; }
  res.status(500).json(buildErrorEnvelope(new AppError('INTERNAL_ERROR'), cid));
}
