/**
 * ReportSettingsController — Module 11.7 Report Settings
 *
 * No ConsentGuard — all paths return workspace-level config only.
 * No individual developer data on any path.
 *
 * Route map (all under /api/v1):
 *   GET   /workspaces/:workspaceId/report-settings        getSettings
 *   PATCH /workspaces/:workspaceId/report-settings        patchSettings
 *   GET   /workspaces/:workspaceId/report-recipients      getRecipients
 *   POST  /projects/:projectId/subscribers                addSubscriber
 *   DELETE /project-subscribers/:subscriberId             removeSubscriber
 *   GET   /workspaces/:workspaceId/scheduled-exports      listScheduledExports
 *
 * Release-blocking test matrix:
 * ─────────────────────────────────────────────────────────────────────────────
 * Group A — Authorization
 *   A1  Non-admin → 403 on GET/PATCH /report-settings, POST/DELETE subscribers,
 *       GET /scheduled-exports
 *   A2  Manager can GET /report-recipients (admin + manager allowed)
 *   A3  Developer → 403 on all 6 endpoints
 *   A4  Cross-workspace request → 404
 *
 * Group B — GET /report-settings
 *   B1  Returns default values when no DB row exists yet (no 404)
 *   B2  Returns persisted values after first PATCH
 *   B3  daily_sections and weekly_sections contain exactly the whitelisted keys
 *
 * Group C — PATCH /report-settings
 *   C1  Partial update of daily_sections only — weekly_sections unchanged
 *   C2  Partial update of weekly_sections only — daily_sections unchanged
 *   C3  Update both blocks in one request
 *   C4  Writes audit_log entry listing changed keys in same TX
 *   C5  Unknown section key → 400 VALIDATION_ERROR
 *   C6  Empty body (no daily_sections and no weekly_sections) → 400
 *   C7  Takes effect on next report generation (not retroactive)
 *
 * Group D — GET /report-recipients
 *   D1  Returns all admin + manager members as default_recipients
 *   D2  Removed member (removed_at NOT NULL) excluded from default_recipients
 *   D3  Returns project_subscriptions grouped by project
 *   D4  Workspace with no subscriptions returns empty project_subscriptions array
 *
 * Group E — POST/DELETE /project-subscribers
 *   E1  POST adds subscription, writes audit_log in same TX
 *   E2  POST with duplicate (project, user, report_type) → 409 CONFLICT
 *   E3  DELETE removes subscription, writes audit_log in same TX
 *   E4  DELETE with unknown subscriber ID → 404
 *   E5  DELETE with wrong workspace_id (cross-workspace) → 404
 *
 * Group F — GET /scheduled-exports
 *   F1  Returns empty items array when no exports configured
 *   F2  Returns all configured exports for workspace, ordered by created_at DESC
 *   F3  Exports from other workspaces not returned
 * ─────────────────────────────────────────────────────────────────────────────
 */

import { z }              from 'zod';
import { AppError }       from '../../shared/errors/codes.js';
import type { Request, Response } from 'express';
import type { ReportSettingsService } from './report-settings.service.js';
import {
  PatchReportSettingsBodySchema,
  AddSubscriberBodySchema,
} from './report-settings.schemas.js';
import type { WorkspaceId, UserId } from '../../shared/types/branded.js';

export class ReportSettingsController {
  constructor(private readonly service: ReportSettingsService) {}

  // ── GET /workspaces/:workspaceId/report-settings ──────────────────────────

  /**
   * Returns current section visibility config.
   * Falls back to defaults when no row exists — never 404.
   *
   * @example response (defaults, no row yet)
   * {
   *   "workspace_id": "ws-uuid",
   *   "daily_sections": {
   *     "header": true, "per_member": true, "aggregate": true,
   *     "project_summary": true, "highlight": true, "risk_flags": true
   *   },
   *   "weekly_sections": {
   *     "team_velocity_trend": true, "top_contributor": true,
   *     "most_improved": true, "project_momentum": true,
   *     "pr_health": true, "team_heartbeat": true
   *   },
   *   "updated_at": "1970-01-01T00:00:00.000Z"
   * }
   */
  getSettings = async (req: Request, res: Response): Promise<void> => {
    try {
      const workspaceId = req.activeMembership!.workspaceId as WorkspaceId;
      const result      = await this.service.getSettings(workspaceId);
      res.json(result);
    } catch (err) {
      this.#handleError(err, res);
    }
  };

  // ── PATCH /workspaces/:workspaceId/report-settings ────────────────────────

  /**
   * Partially updates section visibility. At least one section block required.
   * Only recognised section keys accepted — unknown keys → 400.
   * Audit log written in same transaction.
   *
   * @example hide per-member section and weekly most_improved
   * PATCH body:
   * {
   *   "daily_sections": { "per_member": false },
   *   "weekly_sections": { "most_improved": false }
   * }
   *
   * @example response
   * { "workspace_id": "ws-uuid", "daily_sections": {...}, "weekly_sections": {...} }
   */
  patchSettings = async (req: Request, res: Response): Promise<void> => {
    try {
      const workspaceId = req.activeMembership!.workspaceId as WorkspaceId;
      const actorId     = req.activeMembership!.userId as UserId;
      const body        = PatchReportSettingsBodySchema.parse(req.body);
      const result      = await this.service.patchSettings(workspaceId, actorId, body);
      res.json(result);
    } catch (err) {
      this.#handleError(err, res);
    }
  };

  // ── GET /workspaces/:workspaceId/report-recipients ────────────────────────

  /**
   * Returns default recipients (all admins + managers) and any per-project
   * subscriptions. Used by the Module 5 / 6 delivery engine and by the UI
   * to show the admin which users receive which reports.
   *
   * @example response
   * {
   *   "workspace_id": "ws-uuid",
   *   "default_recipients": [
   *     { "membership_id": "uuid", "user_id": "uuid", "email": "mgr@co.com",
   *       "full_name": "Alice", "role": "manager" }
   *   ],
   *   "project_subscriptions": [
   *     { "id": "sub-uuid", "project_id": "prj-uuid", "project_name": "API",
   *       "user_id": "uuid", "email": "bob@co.com", "full_name": "Bob",
   *       "report_type": "daily", "created_at": "2026-07-09T10:00:00Z" }
   *   ]
   * }
   */
  getRecipients = async (req: Request, res: Response): Promise<void> => {
    try {
      const workspaceId = req.activeMembership!.workspaceId as WorkspaceId;
      const result      = await this.service.getRecipients(workspaceId);
      res.json(result);
    } catch (err) {
      this.#handleError(err, res);
    }
  };

  // ── POST /projects/:projectId/subscribers ─────────────────────────────────

  /**
   * Subscribes a user to project-specific reports.
   * After this, the user receives reports for this project even if they are
   * not in the workspace-default set (admin or manager role).
   *
   * @example body
   * { "user_id": "uuid", "report_type": "daily" }
   *
   * @example response 201
   * { "id": "sub-uuid", "workspace_id": "ws-uuid", "project_id": "prj-uuid",
   *   "user_id": "uuid", "report_type": "daily", "created_at": "..." }
   */
  addSubscriber = async (req: Request, res: Response): Promise<void> => {
    try {
      const workspaceId = req.activeMembership!.workspaceId as WorkspaceId;
      const actorId     = req.activeMembership!.userId as UserId;
      const projectId   = req.params['projectId']!;
      const body        = AddSubscriberBodySchema.parse(req.body);
      const result      = await this.service.addSubscriber(
        workspaceId,
        projectId,
        body.user_id,
        body.report_type,
        actorId,
      );
      res.status(201).json(result);
    } catch (err) {
      this.#handleError(err, res);
    }
  };

  // ── DELETE /project-subscribers/:subscriberId ─────────────────────────────

  /**
   * Removes a project report subscription. Writes audit log in same TX.
   *
   * @example response 204 (no body)
   */
  removeSubscriber = async (req: Request, res: Response): Promise<void> => {
    try {
      const workspaceId    = req.activeMembership!.workspaceId as WorkspaceId;
      const actorId        = req.activeMembership!.userId as UserId;
      const subscriberId   = req.params['subscriberId']!;
      await this.service.removeSubscriber(subscriberId, workspaceId, actorId);
      res.status(204).end();
    } catch (err) {
      this.#handleError(err, res);
    }
  };

  // ── GET /workspaces/:workspaceId/scheduled-exports ────────────────────────

  /**
   * Lists configured scheduled CSV exports for this workspace.
   * Read-only; create/update/delete belongs to Module 13.
   *
   * @example response
   * {
   *   "workspace_id": "ws-uuid",
   *   "items": [
   *     {
   *       "id": "exp-uuid", "recipient_email": "cto@co.com",
   *       "frequency": "weekly",
   *       "scope": { "includes": ["developer_summary", "project_summary"] },
   *       "active": true,
   *       "next_run_at": "2026-07-14T08:00:00Z",
   *       "created_at": "2026-07-01T08:00:00Z"
   *     }
   *   ]
   * }
   */
  listScheduledExports = async (req: Request, res: Response): Promise<void> => {
    try {
      const workspaceId = req.activeMembership!.workspaceId as WorkspaceId;
      const result      = await this.service.listScheduledExports(workspaceId);
      res.json(result);
    } catch (err) {
      this.#handleError(err, res);
    }
  };

  // ── Error handler ─────────────────────────────────────────────────────────

  #handleError(err: unknown, res: Response): void {
    if (err instanceof AppError) {
      const status =
        err.code === 'NOT_FOUND'         ? 404 :
        err.code === 'SUBSCRIPTION_ALREADY_EXISTS' ? 409 :
        err.code === 'VALIDATION_ERROR'  ? 400 :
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
