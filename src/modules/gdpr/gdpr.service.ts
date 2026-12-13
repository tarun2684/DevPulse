/**
 * GdprService — Module 14.6 Privacy and Compliance business logic.
 *
 * Covers:
 *   requestExport         — Art.20: self-initiated export request (rate-limited 1/24h)
 *   listOwnRequests       — user's own GDPR request history
 *   getOwnRequest         — single request status + signed URL
 *   requestDeletion       — Art.17: self-initiated deletion (rate-limited 1/30d)
 *   listPendingDeletions  — admin surface: pending deletions in workspace
 *   getDpaInfo            — public: current DPA version and URL
 *   acknowledgeDpa        — admin: record DPA version acknowledgement
 *
 * Rules enforced:
 *   §4.7.1   Audit written in same TX as action.
 *   §5.4.3   No external I/O inside DB transactions.
 *   §8.4.1   All errors are AppError with stable codes.
 *   §11.3.3  Deletion confirmation matches user email exactly (case-sensitive).
 *
 * Rate limits:
 *   GDPR export:    1 request per user per 24 hours.
 *   GDPR deletion:  1 request per user per 30 days.
 *
 * SLA:
 *   Both kinds: sla_deadline = requested_at + 30 days (PRD §14.6).
 *   SLA monitoring is handled by a separate daily BullMQ worker.
 *
 * Worker enqueueing:
 *   requestExport and requestDeletion enqueue BullMQ jobs AFTER the TX
 *   commits (§5.4.3). The job payload carries the gdpr_requests row id.
 */

import { AppError }                from '../../shared/errors/codes.js';
import type { DatabaseTransaction } from '../../shared/db/types.js';
import type { UserId, WorkspaceId } from '../../shared/types/branded.js';
import type { GdprRepository }     from './gdpr.repository.js';
import type { AuditRepository }    from '../audit/audit.repository.js';
import type {
  GdprRequestItem,
  GdprRequestCreatedResponse,
  AdminPendingDeletionItem,
  DpaInfoResponse,
  DpaAcknowledgedResponse,
}                                  from './gdpr.schemas.js';

/** Milliseconds in 24 hours — export rate-limit window. */
const EXPORT_RATE_LIMIT_MS = 24 * 60 * 60 * 1_000;

/** Milliseconds in 30 days — deletion rate-limit window. */
const DELETION_RATE_LIMIT_MS = 30 * 24 * 60 * 60 * 1_000;

/** SLA: 30 days from request (PRD §14.6, Art.17). */
const SLA_DAYS = 30;

/**
 * Current published DPA version and its object-storage URL.
 * In production these come from environment/config; here they are constants
 * for clarity. A real implementation would read from SecretsVault or a config table.
 */
const CURRENT_DPA_VERSION = '2026-07-01';
const CURRENT_DPA_URL     = 'https://storage.devpulse.io/legal/dpa-2026-07-01.pdf';

export interface GdprJobEnqueuer {
  enqueueGdprExport(requestId: string):    Promise<void>;
  enqueueGdprDeletion(requestId: string):  Promise<void>;
}

export class GdprService {
  constructor(
    private readonly gdprRepo:        GdprRepository,
    private readonly auditRepo:       AuditRepository,
    private readonly withTransaction: DatabaseTransaction,
    private readonly jobEnqueuer:     GdprJobEnqueuer,
  ) {}

  // ── Art.20 Export ─────────────────────────────────────────────────────────

  /**
   * Submits a GDPR data-export request (Art.20).
   * Rate-limited: rejects if the same user already has a request in the last 24 hours.
   *
   * @example
   * const res = await gdprService.requestExport(userId);
   * // res.requestId is the gdpr_requests row id; status = 'received'
   */
  async requestExport(userId: UserId): Promise<GdprRequestCreatedResponse> {
    // Rate-limit check
    const latest = await this.gdprRepo.findLatestForUser(userId, 'export');
    if (latest) {
      const elapsed = Date.now() - latest.requested_at.getTime();
      if (elapsed < EXPORT_RATE_LIMIT_MS) {
        throw new AppError('GDPR_EXPORT_RATE_LIMITED');
      }
    }

    const slaDeadline = new Date(Date.now() + SLA_DAYS * 24 * 60 * 60 * 1_000);

    const row = await this.withTransaction(async (tx) => {
      const inserted = await this.gdprRepo.insertRequest(
        {
          userId:      userId as string,
          workspaceId: null, // cross-workspace export
          kind:        'export',
          slaDeadline,
        },
        tx,
      );

      await this.auditRepo.insert(
        {
          workspaceId:  null,
          actorUserId:  userId,
          actionType:   'gdpr.export_requested',
          targetType:   'gdpr_request',
          targetId:     inserted.id,
          priorState:   null,
          newState:     { kind: 'export', status: 'received' },
          metadata:     { sla_deadline: slaDeadline.toISOString() },
        },
        tx,
      );

      return inserted;
    });

    // Enqueue worker AFTER TX commits (§5.4.3)
    await this.jobEnqueuer.enqueueGdprExport(row.id);

    return {
      requestId:   row.id,
      status:      'received',
      slaDeadline: slaDeadline.toISOString(),
      message:     'Your data export request has been received. You will be notified when the download is ready (within 30 days).',
    };
  }

  // ── Request listing ───────────────────────────────────────────────────────

  /** Returns all GDPR requests for the authenticated user, newest first. */
  async listOwnRequests(userId: UserId): Promise<GdprRequestItem[]> {
    const rows = await this.gdprRepo.findAllForUser(userId);
    return rows.map(r => this.#toItem(r));
  }

  /** Returns a single GDPR request by id, scoped to the user. */
  async getOwnRequest(id: string, userId: UserId): Promise<GdprRequestItem> {
    const row = await this.gdprRepo.findByIdForUser(id, userId);
    if (!row) throw new AppError('GDPR_REQUEST_NOT_FOUND');
    return this.#toItem(row);
  }

  // ── Art.17 Deletion ───────────────────────────────────────────────────────

  /**
   * Submits a GDPR deletion request (Art.17).
   * Rate-limited: 1 per 30 days.
   * Requires confirmation text to match the user's current email exactly.
   *
   * @example
   * await gdprService.requestDeletion(userId, 'alice@acme.com', 'alice@acme.com');
   */
  async requestDeletion(
    userId:           UserId,
    userEmail:        string,
    confirmationText: string,
  ): Promise<GdprRequestCreatedResponse> {
    // Typed confirmation guard (case-sensitive)
    if (confirmationText !== userEmail) {
      throw new AppError('GDPR_DELETION_CONFIRMATION_MISMATCH');
    }

    // Rate-limit check
    const latest = await this.gdprRepo.findLatestForUser(userId, 'deletion');
    if (latest) {
      const elapsed = Date.now() - latest.requested_at.getTime();
      if (elapsed < DELETION_RATE_LIMIT_MS) {
        throw new AppError('GDPR_DELETION_RATE_LIMITED');
      }
    }

    const slaDeadline = new Date(Date.now() + SLA_DAYS * 24 * 60 * 60 * 1_000);

    const row = await this.withTransaction(async (tx) => {
      const inserted = await this.gdprRepo.insertRequest(
        {
          userId:      userId as string,
          workspaceId: null,
          kind:        'deletion',
          slaDeadline,
        },
        tx,
      );

      await this.auditRepo.insert(
        {
          workspaceId:  null,
          actorUserId:  userId,
          actionType:   'gdpr.deletion_requested',
          targetType:   'gdpr_request',
          targetId:     inserted.id,
          priorState:   null,
          newState:     { kind: 'deletion', status: 'received' },
          metadata:     { sla_deadline: slaDeadline.toISOString() },
        },
        tx,
      );

      return inserted;
    });

    // Enqueue worker AFTER TX commits (§5.4.3)
    await this.jobEnqueuer.enqueueGdprDeletion(row.id);

    return {
      requestId:   row.id,
      status:      'received',
      slaDeadline: slaDeadline.toISOString(),
      message:     'Your account deletion request has been received. All attributable data will be permanently deleted within 30 days. This action cannot be undone.',
    };
  }

  // ── Admin surface ─────────────────────────────────────────────────────────

  /**
   * Returns pending deletion requests for users who are members of the workspace.
   * Used by admins to prepare for data deletion processing.
   * RBAC: admin only (enforced at controller level).
   */
  async listPendingDeletions(workspaceId: string): Promise<AdminPendingDeletionItem[]> {
    const rows = await this.gdprRepo.findPendingDeletionsForWorkspace(workspaceId);
    return rows.map(r => ({
      requestId:   r.id,
      userId:      r.user_id,
      requestedAt: r.requested_at.toISOString(),
      slaDeadline: r.sla_deadline.toISOString(),
      status:      r.status as 'received' | 'running',
    }));
  }

  // ── DPA ───────────────────────────────────────────────────────────────────

  /** Returns the current DPA version and download URL. Public endpoint. */
  getDpaInfo(): DpaInfoResponse {
    return {
      dpaUrl:  CURRENT_DPA_URL,
      version: CURRENT_DPA_VERSION,
    };
  }

  /**
   * Records a workspace admin's explicit acknowledgement of the DPA.
   * The dpaVersion must match CURRENT_DPA_VERSION.
   * RBAC: admin only (enforced at controller level).
   */
  async acknowledgeDpa(
    workspaceId: WorkspaceId,
    actorUserId: UserId,
    dpaVersion:  string,
  ): Promise<DpaAcknowledgedResponse> {
    if (dpaVersion !== CURRENT_DPA_VERSION) {
      throw new AppError('DPA_VERSION_INVALID');
    }

    const row = await this.withTransaction(async (tx) => {
      const inserted = await this.gdprRepo.insertDpaAcknowledgement(
        {
          workspaceId,
          adminUserId: actorUserId as string,
          dpaVersion,
        },
        tx,
      );

      await this.auditRepo.insert(
        {
          workspaceId,
          actorUserId,
          actionType:  'dpa.acknowledged',
          targetType:  'workspace',
          targetId:    workspaceId,
          priorState:  null,
          newState:    { dpa_version: dpaVersion },
          metadata:    {},
        },
        tx,
      );

      return inserted;
    });

    return {
      workspaceId:    row.workspace_id,
      dpaVersion:     row.dpa_version,
      acknowledgedAt: row.acknowledged_at.toISOString(),
      acknowledgedBy: row.admin_user_id,
    };
  }

  // ── Private helpers ───────────────────────────────────────────────────────

  #toItem(r: import('./gdpr.repository.js').GdprRequestRow): GdprRequestItem {
    return {
      id:          r.id,
      kind:        r.kind,
      status:      r.status,
      requestedAt: r.requested_at.toISOString(),
      slaDeadline: r.sla_deadline.toISOString(),
      startedAt:   r.started_at?.toISOString() ?? null,
      completedAt: r.completed_at?.toISOString() ?? null,
      artifactUrl: r.artifact_url,
      error:       r.error,
    };
  }
}
