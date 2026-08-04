/**
 * IntegrationMgmtController — Module 11.5 admin integration management.
 *
 * All endpoints: RBAC = admin.
 * No ConsentGuard — integration config is workspace-level infrastructure.
 *
 * Security:
 * - token_ref / secret_ref are NEVER present in request or response shapes.
 *   The service layer enforces this; this controller never touches vault paths.
 * - Route params are UUID-validated before forwarding to service.
 *
 * Release-blocking test matrix:
 * ─────────────────────────────────────────────────────────────────────────────
 * Group A — Authorization
 *   A1  Non-admin member → 403 on all 7 endpoints
 *   A2  Cross-workspace request → 404 INTEGRATION_NOT_FOUND
 *
 * Group B — List integrations
 *   B1  Returns count_of_monitored_repositories correctly (0 when none monitored)
 *   B2  Disconnected integrations appear in the list with disconnected_at set
 *   B3  token_ref absent from every list item
 *
 * Group C — Get integration detail
 *   C1  webhook_health array contains one entry per registered webhook
 *   C2  token_ref absent from response
 *   C3  404 when integration not found
 *
 * Group D — Disconnect
 *   D1  health='disconnected' and disconnected_at set after call
 *   D2  All monitored repos under integration have monitored=false after call
 *   D3  monitored_repos_unset count correct in response
 *   D4  Audit log row written in same transaction (integration.disconnected)
 *   D5  409 INTEGRATION_DISCONNECTED when already disconnected
 *   D6  Vault secret deleted post-tx (best-effort; failure does not error)
 *   D7  Webhook deregistration called post-tx (best-effort; failure does not error)
 *   D8  token_ref absent from audit log metadata
 *
 * Group E — Reconnect / health-check
 *   E1  Reconnect with health≠token_expired → 400 VALIDATION_ERROR
 *   E2  Reconnect PAT integration → 400 VALIDATION_ERROR
 *   E3  Health-check updates last_health_check_at
 *   E4  Health-check on disconnected integration → 409 INTEGRATION_DISCONNECTED
 *
 * Group F — Webhook health & failures
 *   F1  webhook-health returns empty array for integration with no webhooks
 *   F2  webhook-failures respects 30-day retention window
 *   F3  webhook-failures cursor pagination: next_cursor present when more rows exist
 *   F4  secret_ref absent from all webhook responses
 * ─────────────────────────────────────────────────────────────────────────────
 */

import { z }              from 'zod';
import { AppError }       from '../../shared/errors/codes.js';
import type { Request, Response } from 'express';
import type { IntegrationMgmtService } from './integration-mgmt.service.js';
import { ListWebhookFailuresQuerySchema } from './integration-mgmt.schemas.js';
import type { WorkspaceId }      from '../../shared/types/branded.js';
import type { IntegrationId }    from './integrations.repository.js';
import type { UserId }           from '../../shared/types/branded.js';

export class IntegrationMgmtController {
  constructor(private readonly service: IntegrationMgmtService) {}

  // ── GET /api/v1/workspaces/:id/integrations ───────────────────────────────

  /**
   * @example response
   * {
   *   "items": [{
   *     "id": "int-uuid",
   *     "platform": "github",
   *     "scope": "org",
   *     "health": "connected",
   *     "count_of_monitored_repositories": 5,
   *     "installed_at": "2026-01-15T10:00:00.000Z"
   *   }]
   * }
   */
  listIntegrations = async (req: Request, res: Response): Promise<void> => {
    try {
      const workspaceId = req.activeMembership!.workspaceId as WorkspaceId;
      const result      = await this.service.listIntegrations(workspaceId);
      res.json(result);
    } catch (err) {
      this.#handleError(err, res);
    }
  };

  // ── GET /api/v1/integrations/:id ─────────────────────────────────────────

  /**
   * @example response
   * {
   *   "id": "int-uuid",
   *   "platform": "github",
   *   "scope": "org",
   *   "health": "webhook_error",
   *   "count_of_monitored_repositories": 3,
   *   "webhook_health": [{
   *     "webhook_id": "wh-uuid",
   *     "repository_name": "acme/api",
   *     "registration_status": "registered",
   *     "delivery_health": "failed",
   *     "consecutive_failures": 7
   *   }]
   * }
   */
  getIntegration = async (req: Request, res: Response): Promise<void> => {
    try {
      const workspaceId     = req.activeMembership!.workspaceId as WorkspaceId;
      const integrationId   = req.params['id'] as IntegrationId;
      const result          = await this.service.getIntegration(integrationId, workspaceId);
      res.json(result);
    } catch (err) {
      this.#handleError(err, res);
    }
  };

  // ── POST /api/v1/integrations/:id/reconnect ───────────────────────────────

  /**
   * Starts an OAuth reconnect flow for a token_expired integration.
   *
   * @example response
   * {
   *   "auth_url": "https://github.com/login/oauth/authorize?...",
   *   "state": "randomstate",
   *   "expires_at": "2026-07-08T10:10:00.000Z"
   * }
   */
  reconnect = async (req: Request, res: Response): Promise<void> => {
    try {
      const workspaceId   = req.activeMembership!.workspaceId as WorkspaceId;
      const actorUserId   = req.activeMembership!.userId as UserId;
      const integrationId = req.params['id'] as IntegrationId;
      const result        = await this.service.reconnect(integrationId, workspaceId, actorUserId);
      res.json(result);
    } catch (err) {
      this.#handleError(err, res);
    }
  };

  // ── POST /api/v1/integrations/:id/health-check ───────────────────────────

  /**
   * Forces an immediate live health check.
   *
   * @example response
   * {
   *   "id": "int-uuid",
   *   "health": "connected",
   *   "last_health_check_at": "2026-07-08T09:00:00.000Z",
   *   "count_of_monitored_repositories": 5
   * }
   */
  healthCheck = async (req: Request, res: Response): Promise<void> => {
    try {
      const workspaceId   = req.activeMembership!.workspaceId as WorkspaceId;
      const actorUserId   = req.activeMembership!.userId as UserId;
      const integrationId = req.params['id'] as IntegrationId;
      const result        = await this.service.healthCheck(integrationId, workspaceId, actorUserId);
      res.json(result);
    } catch (err) {
      this.#handleError(err, res);
    }
  };

  // ── DELETE /api/v1/integrations/:id ──────────────────────────────────────

  /**
   * Disconnects an integration (4-step: disconnect → unmonitor repos → deregister webhooks → delete vault secret).
   *
   * @example response
   * {
   *   "id": "int-uuid",
   *   "health": "disconnected",
   *   "disconnected_at": "2026-07-08T09:05:00.000Z",
   *   "monitored_repos_unset": 3
   * }
   */
  disconnectIntegration = async (req: Request, res: Response): Promise<void> => {
    try {
      const workspaceId   = req.activeMembership!.workspaceId as WorkspaceId;
      const actorUserId   = req.activeMembership!.userId as UserId;
      const integrationId = req.params['id'] as IntegrationId;
      const result        = await this.service.disconnect(integrationId, workspaceId, actorUserId);
      res.json(result);
    } catch (err) {
      this.#handleError(err, res);
    }
  };

  // ── GET /api/v1/integrations/:id/webhook-health ──────────────────────────

  /**
   * Returns per-repository webhook status.
   *
   * @example response
   * {
   *   "integration_id": "int-uuid",
   *   "items": [{
   *     "webhook_id": "wh-uuid",
   *     "repository_name": "acme/api",
   *     "registration_status": "registered",
   *     "delivery_health": "healthy",
   *     "consecutive_failures": 0
   *   }]
   * }
   */
  listWebhookHealth = async (req: Request, res: Response): Promise<void> => {
    try {
      const workspaceId   = req.activeMembership!.workspaceId as WorkspaceId;
      const integrationId = req.params['id'] as IntegrationId;
      const result        = await this.service.listWebhookHealth(integrationId, workspaceId);
      res.json(result);
    } catch (err) {
      this.#handleError(err, res);
    }
  };

  // ── GET /api/v1/integrations/:id/webhook-failures ────────────────────────

  /**
   * Returns paginated webhook failures (30-day retention, cursor on id DESC).
   *
   * @example request
   * GET /api/v1/integrations/int-uuid/webhook-failures?page_size=25&cursor=MTIz
   *
   * @example response
   * {
   *   "integration_id": "int-uuid",
   *   "items": [{
   *     "id": "456",
   *     "repository_name": "acme/api",
   *     "failure_type": "delivery",
   *     "error_message": "timeout",
   *     "attempt_number": 2,
   *     "created_at": "2026-07-07T08:00:00.000Z"
   *   }],
   *   "next_cursor": "NDU1"
   * }
   */
  listWebhookFailures = async (req: Request, res: Response): Promise<void> => {
    try {
      const workspaceId   = req.activeMembership!.workspaceId as WorkspaceId;
      const integrationId = req.params['id'] as IntegrationId;
      const query         = ListWebhookFailuresQuerySchema.parse(req.query);
      const result        = await this.service.listWebhookFailures(
        integrationId, workspaceId, query.cursor, query.page_size,
      );
      res.json(result);
    } catch (err) {
      this.#handleError(err, res);
    }
  };

  // ── Error handler ─────────────────────────────────────────────────────────

  #handleError(err: unknown, res: Response): void {
    if (err instanceof AppError) {
      const status =
        err.code === 'INTEGRATION_NOT_FOUND'    ? 404 :
        err.code === 'INTEGRATION_DISCONNECTED' ? 409 :
        err.code === 'VALIDATION_ERROR'         ? 400 :
        500;
      res.status(status).json({ error: err.code, details: err.details });
      return;
    }
    if (err instanceof z.ZodError) {
      res.status(400).json({ error: 'VALIDATION_ERROR', details: err.issues });
      return;
    }
    res.status(500).json({ error: 'INTERNAL_ERROR' });
  }
}
