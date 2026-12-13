/**
 * GdprController — route handlers for Module 14.6 Privacy and Compliance.
 *
 * Routes:
 *   POST  /api/v1/me/gdpr/export-request          — Art.20 self-initiated export
 *   GET   /api/v1/me/gdpr/requests                — list own GDPR requests
 *   GET   /api/v1/me/gdpr/requests/:id            — single request status + URL
 *   POST  /api/v1/me/gdpr/deletion-request        — Art.17 self-initiated deletion
 *   GET   /api/v1/admin/gdpr/deletion-requests    — admin: pending deletions in workspace
 *   GET   /api/v1/legal/dpa                       — public: current DPA info
 *   POST  /api/v1/workspaces/:id/dpa/acknowledge  — admin: acknowledge DPA version
 *
 * Guards:
 *   /me/* routes:          AuthGuard (session cookie).
 *   /admin/* routes:       AuthGuard + RbacGuard('admin').
 *   /workspaces/:id/dpa/*: AuthGuard + RbacGuard('admin') for that workspace.
 *   /legal/*:              Public (no auth).
 *
 * The service enforces rate limits and business rules.
 * Error handling is delegated to the shared ErrorHandler middleware.
 */

import type { Request, Response, NextFunction } from 'express';
import {
  GdprDeletionRequestBodySchema,
  DpaAcknowledgeBodySchema,
}                                               from './gdpr.schemas.js';
import type { GdprService }                     from './gdpr.service.js';
import type { UserId, WorkspaceId }            from '../../shared/types/branded.js';

export class GdprController {
  constructor(private readonly gdprService: GdprService) {}

  // ── POST /me/gdpr/export-request ─────────────────────────────────────────

  /**
   * Submits a GDPR data export request (Article 20 portability right).
   * Rate-limited to 1 request per 24 hours.
   *
   * @example request
   * POST /api/v1/me/gdpr/export-request
   * (no body required)
   *
   * @example response 202
   * {
   *   "data": {
   *     "requestId": "550e8400-...",
   *     "status": "received",
   *     "slaDeadline": "2026-08-12T10:00:00.000Z",
   *     "message": "Your data export request has been received..."
   *   }
   * }
   */
  requestExport = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const userId = req.session!.userId as UserId;
      const result = await this.gdprService.requestExport(userId);
      res.status(202).json({ data: result });
    } catch (err) {
      next(err);
    }
  };

  // ── GET /me/gdpr/requests ─────────────────────────────────────────────────

  /**
   * Lists all GDPR requests (export + deletion) for the authenticated user.
   *
   * @example response 200
   * { "data": { "items": [{ "id": "...", "kind": "export", "status": "complete", ... }] } }
   */
  listOwnRequests = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const userId = req.session!.userId as UserId;
      const items  = await this.gdprService.listOwnRequests(userId);
      res.status(200).json({ data: { items } });
    } catch (err) {
      next(err);
    }
  };

  // ── GET /me/gdpr/requests/:id ─────────────────────────────────────────────

  /**
   * Returns the status of a specific GDPR request.
   * If kind=export and status=complete, includes a pre-signed artifactUrl.
   *
   * @example response 200
   * { "data": { "id": "...", "status": "complete", "artifactUrl": "https://..." } }
   */
  getOwnRequest = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const userId = req.session!.userId as UserId;
      const id     = req.params['id']!;
      const item   = await this.gdprService.getOwnRequest(id, userId);
      res.status(200).json({ data: item });
    } catch (err) {
      next(err);
    }
  };

  // ── POST /me/gdpr/deletion-request ───────────────────────────────────────

  /**
   * Submits a GDPR deletion request (Article 17 right to erasure).
   * Rate-limited to 1 request per 30 days.
   * Requires the user to type their email exactly as confirmation.
   *
   * @example request
   * POST /api/v1/me/gdpr/deletion-request
   * { "confirmationText": "alice@acme.com" }
   *
   * @example response 202
   * {
   *   "data": {
   *     "requestId": "550e8400-...",
   *     "status": "received",
   *     "slaDeadline": "2026-08-12T10:00:00.000Z",
   *     "message": "Your account deletion request has been received..."
   *   }
   * }
   */
  requestDeletion = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const userId    = req.session!.userId as UserId;
      const userEmail = req.session!.email as string; // loaded by AuthGuard
      const body      = GdprDeletionRequestBodySchema.parse(req.body);
      const result    = await this.gdprService.requestDeletion(userId, userEmail, body.confirmationText);
      res.status(202).json({ data: result });
    } catch (err) {
      next(err);
    }
  };

  // ── GET /admin/gdpr/deletion-requests ────────────────────────────────────

  /**
   * Returns pending GDPR deletion requests for users in the admin's workspace.
   * Allows admins to anticipate and prepare for data deletion processing.
   *
   * RBAC: admin only (enforced by RbacGuard at router registration).
   *
   * @example response 200
   * { "data": { "items": [{ "requestId": "...", "userId": "...", "slaDeadline": "..." }] } }
   */
  listPendingDeletions = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const workspaceId = req.params['workspaceId']!;
      const items       = await this.gdprService.listPendingDeletions(workspaceId);
      res.status(200).json({ data: { items } });
    } catch (err) {
      next(err);
    }
  };

  // ── GET /legal/dpa ────────────────────────────────────────────────────────

  /**
   * Returns the current DPA version and its download URL. Public endpoint.
   *
   * @example response 200
   * { "data": { "dpaUrl": "https://storage.devpulse.io/legal/dpa-2026-07-01.pdf", "version": "2026-07-01" } }
   */
  getDpaInfo = async (_req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const info = this.gdprService.getDpaInfo();
      res.status(200).json({ data: info });
    } catch (err) {
      next(err);
    }
  };

  // ── POST /workspaces/:id/dpa/acknowledge ─────────────────────────────────

  /**
   * Records a workspace admin's explicit acknowledgement of the DPA.
   * The dpaVersion must match the current version returned by GET /api/v1/legal/dpa.
   *
   * RBAC: admin of the workspace (enforced by RbacGuard at router registration).
   *
   * @example request
   * POST /api/v1/workspaces/ws_123/dpa/acknowledge
   * { "dpaVersion": "2026-07-01" }
   *
   * @example response 200
   * { "data": { "workspaceId": "...", "dpaVersion": "2026-07-01", "acknowledgedAt": "..." } }
   */
  acknowledgeDpa = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const workspaceId = req.params['id']!;
      const actorUserId = req.session!.userId as UserId;
      const body        = DpaAcknowledgeBodySchema.parse(req.body);
      const result      = await this.gdprService.acknowledgeDpa(
        workspaceId as WorkspaceId,
        actorUserId,
        body.dpaVersion,
      );
      res.status(200).json({ data: result });
    } catch (err) {
      next(err);
    }
  };
}
