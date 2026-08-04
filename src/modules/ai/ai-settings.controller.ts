/**
 * AI Settings controller — route handlers for PRD Module 4.1.
 *
 * Route map (all under /api/v1, admin-only):
 *   GET   /workspaces/:wsId/ai/settings   getSettings
 *   PATCH /workspaces/:wsId/ai/settings   updateSettings
 *   GET   /workspaces/:wsId/ai/usage      getUsage
 *   POST  /workspaces/:wsId/ai/test       testProvider
 *
 * No ConsentGuard — workspace-level AI configuration, not individual
 * developer data (Rules §4.2.1).
 *
 * Rules §8.3.1 — every request validated with Zod at this boundary.
 */

import { z }                            from 'zod';
import { AppError, buildErrorEnvelope } from '../../shared/errors/codes.js';
import type { Request, Response }       from '../http/types.js';
import type { AiSettingsService }        from './ai-settings.service.js';
import type { AiGateService }            from './ai-gate.service.js';
import type { WorkspaceId, UserId }      from '../../shared/types/branded.js';
import {
  UpdateAiSettingsBodySchema,
  AiUsageQuerySchema,
  TestAiProviderBodySchema,
} from './ai-settings.schemas.js';

const WorkspaceIdParam = z.object({ workspaceId: z.string().uuid() });

// ---------------------------------------------------------------------------
// GET /workspaces/:wsId/ai/settings
// ---------------------------------------------------------------------------

/**
 * @openapi GET /api/v1/workspaces/{workspaceId}/ai/settings
 * Returns the workspace's AI configuration: feature toggle, active
 * provider, insight cadence/sensitivity, and daily cost cap.
 *
 * @example response
 * {
 *   "workspace_id": "b3c1f7e0-4f2a-4b8e-9c1a-2d3e4f5a6b7c",
 *   "ai_enabled": true,
 *   "provider_key": "anthropic",
 *   "insight_frequency": "daily",
 *   "insight_sensitivity": "standard",
 *   "daily_cost_cap_usd_cents": 1000,
 *   "updated_at": "2026-06-12T08:00:00.000Z"
 * }
 */
export async function getSettings(req: Request, res: Response, service: AiSettingsService): Promise<void> {
  const { workspaceId } = WorkspaceIdParam.parse(req.params);
  const result = await service.get(workspaceId as WorkspaceId);
  res.status(200).json(result);
}

// ---------------------------------------------------------------------------
// PATCH /workspaces/:wsId/ai/settings
// ---------------------------------------------------------------------------

/**
 * @openapi PATCH /api/v1/workspaces/{workspaceId}/ai/settings
 * Updates one or more AI configuration fields. Admin-only. Writes
 * audit_log in the same transaction (Rules §4.7.1).
 *
 * @example disable AI for the workspace
 * { "ai_enabled": false }
 *
 * @example switch to the mock provider (CI provider-swap smoke test)
 * { "provider_key": "mock" }
 *
 * @example raise the daily cost cap and switch to weekly insights
 * { "daily_cost_cap_usd_cents": 2500, "insight_frequency": "weekly" }
 *
 * @example response
 * {
 *   "workspace_id": "b3c1f7e0-4f2a-4b8e-9c1a-2d3e4f5a6b7c",
 *   "ai_enabled": false,
 *   "provider_key": "anthropic",
 *   "insight_frequency": "daily",
 *   "insight_sensitivity": "standard",
 *   "daily_cost_cap_usd_cents": 1000,
 *   "updated_at": "2026-06-12T09:15:00.000Z"
 * }
 */
export async function updateSettings(req: Request, res: Response, service: AiSettingsService): Promise<void> {
  const { workspaceId } = WorkspaceIdParam.parse(req.params);
  const body            = UpdateAiSettingsBodySchema.parse(req.body);
  const actorUserId     = req.user.userId as UserId;
  const result = await service.update(workspaceId as WorkspaceId, actorUserId, body);
  res.status(200).json(result);
}

// ---------------------------------------------------------------------------
// GET /workspaces/:wsId/ai/usage
// ---------------------------------------------------------------------------

/**
 * @openapi GET /api/v1/workspaces/{workspaceId}/ai/usage
 * Returns AI provider usage counters for a date range (default: last 7
 * days) plus today's cost-cap status (Rules §9.10 — alert at 80%).
 *
 * @example default (last 7 days)
 * GET /api/v1/workspaces/ws-uuid/ai/usage
 *
 * @example explicit range
 * GET /api/v1/workspaces/ws-uuid/ai/usage?from=2026-05-13&to=2026-06-12
 *
 * @example response
 * {
 *   "items": [
 *     { "date": "2026-06-12", "provider_key": "anthropic", "call_count": 142, "estimated_cost_usd_cents": 87 }
 *   ],
 *   "daily_cost_cap_usd_cents": 1000,
 *   "today_cost_usd_cents": 87,
 *   "cap_alert": false
 * }
 */
export async function getUsage(req: Request, res: Response, service: AiSettingsService): Promise<void> {
  const { workspaceId } = WorkspaceIdParam.parse(req.params);
  const query           = AiUsageQuerySchema.parse(req.query);

  const to   = query.to   ?? new Date().toISOString().slice(0, 10);
  const from = query.from ?? defaultFromDate(to, 7);

  const result = await service.getUsage(workspaceId as WorkspaceId, from, to);
  res.status(200).json(result);
}

function defaultFromDate(toDate: string, daysBack: number): string {
  const d = new Date(`${toDate}T00:00:00.000Z`);
  d.setUTCDate(d.getUTCDate() - daysBack);
  return d.toISOString().slice(0, 10);
}

// ---------------------------------------------------------------------------
// POST /workspaces/:wsId/ai/test
// ---------------------------------------------------------------------------

/**
 * @openapi POST /api/v1/workspaces/{workspaceId}/ai/test
 * Admin-only connectivity smoke test: runs classifyCommit against the
 * workspace's currently configured provider with a sample commit message.
 * Does not persist anything and does not count toward the daily cost cap
 * accounting in this endpoint (Rules §9.10 covers production calls only).
 *
 * Returns AI_DISABLED (422) if the workspace has AI turned off.
 *
 * @example request
 * { "sample_message": "fix: correct off-by-one error in pagination" }
 *
 * @example response
 * {
 *   "provider_key": "anthropic",
 *   "model_version": "claude-haiku-4-5-20251001",
 *   "classification": { "tag": "bugfix", "confidence": 0.93 }
 * }
 */
export async function testProvider(
  req: Request,
  res: Response,
  service: AiSettingsService,
  gate: AiGateService,
): Promise<void> {
  const { workspaceId } = WorkspaceIdParam.parse(req.params);
  const body            = TestAiProviderBodySchema.parse(req.body);

  await gate.assertAiAvailable(workspaceId as WorkspaceId);

  const provider = await gate.resolveProvider(workspaceId as WorkspaceId);
  const settings = await service.get(workspaceId as WorkspaceId);

  const prompt = `You are a commit intent classifier. Classify the following commit message into one of: feature, bugfix, refactor, test, docs, chore. Respond with JSON: {"tag": "...", "confidence": 0.0-1.0}.\n\nCommit message:\n"""\n${body.sample_message}\n"""`;

  const classification = await provider.classifyCommit(prompt);

  res.status(200).json({
    provider_key:  settings.provider_key,
    model_version: provider.getModelVersion(),
    classification,
  });
}

// ---------------------------------------------------------------------------
// Error handler
// ---------------------------------------------------------------------------

export function aiSettingsErrorHandler(err: unknown, req: Request, res: Response): void {
  const cid = (req.headers?.['x-correlation-id'] as string) ?? 'unknown';
  if (err instanceof AppError) { res.status(err.status).json(buildErrorEnvelope(err, cid)); return; }
  if (err instanceof z.ZodError) { res.status(400).json(buildErrorEnvelope(new AppError('VALIDATION_ERROR', { issues: err.issues }), cid)); return; }
  res.status(500).json(buildErrorEnvelope(new AppError('INTERNAL_ERROR'), cid));
}
