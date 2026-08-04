/**
 * snapshots.service.ts — Module 13.4 Shareable Snapshots orchestration.
 *
 * Public methods:
 *   createSnapshot  — materialize dashboard view, apply consent projection, store
 *                     frozen payload, return raw token once.
 *   getSnapshot     — public token-based read; verify not revoked/expired; increment
 *                     view count; write audit log.
 *   listSnapshots   — cursor-paginated workspace list (admin + manager).
 *   extendSnapshot  — extend expires_at, max 3 extensions.
 *   revokeSnapshot  — set revoked_at immediately.
 *   deleteSnapshot  — hard delete (admin only).
 *
 * Consent model (PRD §13.4 + Rules §4.2):
 *   - Consent is resolved per-developer at creation time via ConsentGuard.buildDecisionMap().
 *   - Non-consented developers are projected into an aggregate row.
 *   - The projected result is FROZEN in rendered_payload JSONB.
 *   - Subsequent consent changes do NOT affect existing snapshots — this is
 *     intentional (PRD: "does not update after generation").
 *   - New snapshots always reflect the current consent state.
 *
 * Token security:
 *   - Raw token: crypto.randomBytes(32).toString('base64url') — 256 bits entropy.
 *   - Stored hash: SHA-256 hex of the raw token.
 *   - Raw token returned ONCE in CreateSnapshotResponse and never recoverable.
 *
 * Plan gate: Growth only (shareableSnapshots capability).
 * Audit: every mutating action writes to audit_log in the same transaction.
 * BullMQ enqueue (cleanup): after tx commit, never inside tx (Rules §5.4.3).
 */

import { createHash, randomBytes }    from 'node:crypto';
import type { DatabaseTransaction }   from '../../shared/db/types.js';
import { AppError }                   from '../../shared/errors/codes.js';
import type { WorkspaceId, UserId, MembershipId } from '../../shared/types/branded.js';
import type { PlanResolver }          from '../../shared/billing/plan-limits.js';
import { getCapabilities }            from '../billing/plans.js';
import type { AuditRepository }       from '../audit/audit.repository.js';
import { AuditActionType }            from '../audit/types.js';
import type { ConsentGuard, ViewerContext } from '../consent/consent.guard.js';
import type { TeamKpisService }       from '../dashboard/team-kpis.service.js';
import type { ProjectKpisService }    from '../dashboard/project-kpis.service.js';
import type { IndividualKpisService } from '../dashboard/individual-kpis.service.js';
import type { SnapshotsRepository, SnapshotId, SnapshotManagementRow } from './snapshots.repository.js';
import type {
  CreateSnapshotRequest,
  ExtendSnapshotRequest,
  SnapshotScope,
  ViewKind,
  CreateSnapshotResponse,
  PublicSnapshotResponse,
  SnapshotSummary,
  SnapshotsListQuery,
  SnapshotsListResponse,
} from './snapshots.schemas.js';

// ── Constants ─────────────────────────────────────────────────────────────────

const MAX_EXTENSIONS = 3;
const MAX_TOTAL_EXPIRY_DAYS = 90;

// ── Deps interface ────────────────────────────────────────────────────────────

export interface SnapshotsServiceDeps {
  snapshotsRepo:   SnapshotsRepository;
  auditRepo:       AuditRepository;
  planResolver:    PlanResolver;
  consentGuard:    ConsentGuard;
  teamKpisSvc:     TeamKpisService;
  projectKpisSvc:  ProjectKpisService;
  individualKpisSvc: IndividualKpisService;
  withTransaction: DatabaseTransaction;
  /** Base URL used to construct shareUrl, e.g. https://app.devpulse.io */
  appBaseUrl:      string;
  logger: {
    info:  (m: string, ctx?: object) => void;
    warn:  (m: string, ctx?: object) => void;
    error: (m: string, ctx?: object) => void;
  };
}

// ── Token helpers ─────────────────────────────────────────────────────────────

function generateRawToken(): string {
  return randomBytes(32).toString('base64url');
}

function hashToken(rawToken: string): string {
  return createHash('sha256').update(rawToken, 'utf8').digest('hex');
}

// ── Cursor helpers ────────────────────────────────────────────────────────────

interface SnapshotCursor {
  createdAt: string;
  id:        string;
}

function encodeCursor(row: SnapshotManagementRow): string {
  const payload: SnapshotCursor = { createdAt: row.created_at.toISOString(), id: row.id };
  return Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
}

function decodeCursor(cursor: string): SnapshotCursor | null {
  try {
    const parsed = JSON.parse(
      Buffer.from(cursor, 'base64url').toString('utf8'),
    ) as Partial<SnapshotCursor>;
    if (!parsed.createdAt || !parsed.id) return null;
    return { createdAt: parsed.createdAt, id: parsed.id };
  } catch {
    return null;
  }
}

// ── Row mapper ────────────────────────────────────────────────────────────────

function toSummary(row: SnapshotManagementRow): SnapshotSummary {
  return {
    id:              row.id,
    workspaceId:     row.workspace_id,
    createdByUserId: row.created_by_user_id,
    viewKind:        row.view_kind,
    scope:           row.scope,
    createdAt:       row.created_at.toISOString(),
    expiresAt:       row.expires_at.toISOString(),
    extendedCount:   row.extended_count,
    revokedAt:       row.revoked_at?.toISOString() ?? null,
    viewCount:       row.view_count,
    lastViewedAt:    row.last_viewed_at?.toISOString() ?? null,
  };
}

// ── Service ───────────────────────────────────────────────────────────────────

export class SnapshotsService {
  constructor(private readonly deps: SnapshotsServiceDeps) {}

  // ── Create ──────────────────────────────────────────────────────────────────

  /**
   * Materializes the requested dashboard view with current consent decisions,
   * freezes the projection into rendered_payload, generates a one-time access
   * token, and writes the row + audit log in a single transaction.
   *
   * The raw token is returned once. It is the caller's responsibility to show
   * it to the user immediately — it cannot be recovered from the DB.
   */
  async createSnapshot(
    workspaceId: WorkspaceId,
    actorUserId: UserId,
    actorMembershipId: MembershipId,
    actorRole:   'admin' | 'manager',
    request:     CreateSnapshotRequest,
  ): Promise<CreateSnapshotResponse> {
    // Plan gate: Growth only.
    const plan = await this.deps.planResolver.resolvePlan(workspaceId);
    const caps = getCapabilities(plan);
    if (!caps.shareableSnapshots) {
      throw new AppError('EXPORT_KIND_NOT_PERMITTED', {
        requiredCapability: 'shareableSnapshots',
        currentPlan: plan,
        upgradeTo: 'growth',
      });
    }

    const expiresInDays = request.expiresInDays ?? 30;
    const expiresAt = new Date();
    expiresAt.setDate(expiresAt.getDate() + expiresInDays);

    // Materialize + consent-project outside the transaction (read-only queries).
    const viewer: ViewerContext = {
      membershipId: actorMembershipId,
      userId:       actorUserId,
      role:         actorRole,
      workspaceId,
    };
    const renderedPayload = await this.#materialize(viewer, workspaceId, request.scope);

    // Generate token before tx — never retry token generation inside a tx.
    const rawToken  = generateRawToken();
    const tokenHash = hashToken(rawToken);

    const row = await this.deps.withTransaction(async (tx) => {
      const inserted = await this.deps.snapshotsRepo.insert({
        workspaceId,
        createdByUserId: actorUserId,
        viewKind:        request.viewKind,
        scope:           request.scope,
        renderedPayload,
        tokenHash,
        expiresAt,
      }, tx);

      await this.deps.auditRepo.insert({
        workspaceId,
        actorUserId,
        actionType:  AuditActionType.SNAPSHOT_CREATED,
        targetType:  'snapshot',
        targetId:    inserted.id,
        priorState:  null,
        newState:    null,
        metadata: {
          viewKind:   request.viewKind,
          expiresAt:  expiresAt.toISOString(),
          scopeKind:  request.scope.kind,
        },
      }, tx);

      return inserted;
    });

    this.deps.logger.info('snapshot.created', {
      snapshotId: row.id,
      workspaceId,
      viewKind: request.viewKind,
    });

    const shareUrl = `${this.deps.appBaseUrl}/api/v1/snapshots/${rawToken}`;

    return {
      snapshotId: row.id,
      shareUrl,
      expiresAt:  expiresAt.toISOString(),
    };
  }

  // ── Public read ─────────────────────────────────────────────────────────────

  /**
   * Public token-based read. No auth required — the token IS the credential.
   * Returns the frozen rendered_payload. Increments view counter.
   * Writes audit log 'snapshot.viewed'.
   */
  async getSnapshot(rawToken: string): Promise<PublicSnapshotResponse> {
    const tokenHash = hashToken(rawToken);
    const row = await this.deps.snapshotsRepo.findByTokenHash(tokenHash);

    if (!row) {
      throw new AppError('SNAPSHOT_NOT_FOUND', {});
    }

    const now = new Date();

    if (row.revoked_at !== null) {
      throw new AppError('SNAPSHOT_EXPIRED_OR_REVOKED', { snapshotId: row.id });
    }

    if (row.expires_at <= now) {
      throw new AppError('SNAPSHOT_EXPIRED_OR_REVOKED', { snapshotId: row.id });
    }

    // Fire-and-forget: increment counter + write audit log. Failures are non-fatal.
    this.#recordView(row.id as SnapshotId, row.workspace_id as WorkspaceId).catch((err) => {
      this.deps.logger.warn('snapshot.view_record_failed', {
        snapshotId: row.id,
        error: String(err),
      });
    });

    return {
      snapshotId:      row.id,
      viewKind:        row.view_kind,
      scope:           row.scope,
      renderedPayload: row.rendered_payload,
      createdAt:       row.created_at.toISOString(),
      expiresAt:       row.expires_at.toISOString(),
    };
  }

  // ── List ────────────────────────────────────────────────────────────────────

  async listSnapshots(
    workspaceId:  WorkspaceId,
    query:        SnapshotsListQuery,
  ): Promise<SnapshotsListResponse> {
    const cursor = query.cursor ? decodeCursor(query.cursor) : null;
    if (query.cursor && !cursor) {
      throw new AppError('VALIDATION_ERROR', { field: 'cursor' });
    }

    const pageSize = query.page_size + 1;

    const rows = await this.deps.snapshotsRepo.listForWorkspace({
      workspaceId,
      cursorCreatedAt: cursor ? new Date(cursor.createdAt) : null,
      cursorId:        cursor ? (cursor.id as SnapshotId) : null,
      pageSize,
    });

    const hasMore = rows.length === pageSize;
    const items   = hasMore ? rows.slice(0, -1) : rows;
    const last    = items.at(-1);

    return {
      workspaceId,
      items:      items.map(toSummary),
      nextCursor: hasMore && last ? encodeCursor(last) : null,
    };
  }

  // ── Extend ──────────────────────────────────────────────────────────────────

  /**
   * Extends expires_at by additionalDays (max 90 total from now, max 3 extensions).
   * RBAC: admin or the snapshot creator — enforced in controller.
   */
  async extendSnapshot(
    workspaceId: WorkspaceId,
    snapshotId:  SnapshotId,
    actorUserId: UserId,
    request:     ExtendSnapshotRequest,
  ): Promise<SnapshotSummary> {
    // Read current state first to validate.
    const existing = await this.deps.snapshotsRepo.findById(snapshotId, workspaceId);
    if (!existing) {
      throw new AppError('SNAPSHOT_NOT_FOUND', {});
    }

    if (existing.extended_count >= MAX_EXTENSIONS) {
      throw new AppError('SNAPSHOT_EXTEND_LIMIT_REACHED', { snapshotId });
    }

    if (existing.revoked_at !== null) {
      throw new AppError('SNAPSHOT_EXPIRED_OR_REVOKED', { snapshotId });
    }

    // Cap: new expiry is min(current + additionalDays, now + MAX_TOTAL_EXPIRY_DAYS)
    const base = existing.expires_at > new Date() ? existing.expires_at : new Date();
    const newExpiresAt = new Date(base.getTime() + request.additionalDays * 86_400_000);
    const maxExpiry    = new Date(Date.now() + MAX_TOTAL_EXPIRY_DAYS * 86_400_000);
    const capped       = newExpiresAt < maxExpiry ? newExpiresAt : maxExpiry;

    const updated = await this.deps.withTransaction(async (tx) => {
      const row = await this.deps.snapshotsRepo.extend(snapshotId, workspaceId, capped, tx);
      if (!row) {
        // SQL guard triggered — extended_count was already at 3 or snapshot revoked.
        throw new AppError('SNAPSHOT_EXTEND_LIMIT_REACHED', { snapshotId });
      }

      await this.deps.auditRepo.insert({
        workspaceId,
        actorUserId,
        actionType:  AuditActionType.SNAPSHOT_EXTENDED,
        targetType:  'snapshot',
        targetId:    snapshotId,
        priorState:  { expiresAt: existing.expires_at.toISOString(), extendedCount: existing.extended_count },
        newState:    { expiresAt: capped.toISOString(),              extendedCount: row.extended_count },
        metadata:    { additionalDays: request.additionalDays },
      }, tx);

      return row;
    });

    return toSummary(updated);
  }

  // ── Revoke ──────────────────────────────────────────────────────────────────

  /**
   * Immediately makes the token unusable.
   * RBAC: admin or the snapshot creator — enforced in controller.
   */
  async revokeSnapshot(
    workspaceId: WorkspaceId,
    snapshotId:  SnapshotId,
    actorUserId: UserId,
  ): Promise<void> {
    const existing = await this.deps.snapshotsRepo.findById(snapshotId, workspaceId);
    if (!existing) {
      throw new AppError('SNAPSHOT_NOT_FOUND', {});
    }

    await this.deps.withTransaction(async (tx) => {
      // Idempotent: revoke returns null if already revoked — that's fine.
      await this.deps.snapshotsRepo.revoke(snapshotId, workspaceId, tx);

      await this.deps.auditRepo.insert({
        workspaceId,
        actorUserId,
        actionType: AuditActionType.SNAPSHOT_REVOKED,
        targetType: 'snapshot',
        targetId:   snapshotId,
        priorState: null,
        newState:   null,
        metadata:   { viewKind: existing.view_kind },
      }, tx);
    });

    this.deps.logger.info('snapshot.revoked', { snapshotId, workspaceId });
  }

  // ── Delete ──────────────────────────────────────────────────────────────────

  /**
   * Hard-delete. Audit log is preserved (it was written for create/revoke events).
   * RBAC: admin only — enforced in controller.
   */
  async deleteSnapshot(
    workspaceId: WorkspaceId,
    snapshotId:  SnapshotId,
    actorUserId: UserId,
  ): Promise<void> {
    await this.deps.withTransaction(async (tx) => {
      await this.deps.auditRepo.insert({
        workspaceId,
        actorUserId,
        actionType: AuditActionType.SNAPSHOT_DELETED,
        targetType: 'snapshot',
        targetId:   snapshotId,
        priorState: null,
        newState:   null,
        metadata:   {},
      }, tx);

      const deleted = await this.deps.snapshotsRepo.deleteById(snapshotId, workspaceId, tx);
      if (!deleted) {
        throw new AppError('SNAPSHOT_NOT_FOUND', {});
      }
    });

    this.deps.logger.info('snapshot.deleted', { snapshotId, workspaceId });
  }

  // ── Private helpers ──────────────────────────────────────────────────────────

  /**
   * Materialize the dashboard view for the given scope + apply consent projection.
   * Non-consented developers are replaced with a synthetic aggregate row.
   * The returned object is what gets frozen into rendered_payload JSONB.
   *
   * This deliberately calls the existing KPI services to ensure snapshot data
   * is the same shape as the live dashboard (no divergence risk).
   */
  async #materialize(
    viewer:      ViewerContext,
    workspaceId: WorkspaceId,
    scope:       SnapshotScope,
  ): Promise<Record<string, unknown>> {
    switch (scope.kind) {
      case 'team': {
        const data = await this.deps.teamKpisSvc.getTeamKpis(
          workspaceId,
          scope.dateRange.fromDate,
          scope.dateRange.toDate,
          null,
        );
        return {
          kind:      'team' as const,
          dateRange: scope.dateRange,
          data:      data as unknown as Record<string, unknown>,
          // Team data is already aggregate — no per-developer consent projection needed.
          consentNote: 'team_aggregate_only',
        };
      }

      case 'project': {
        const data = await this.deps.projectKpisSvc.getProjectKpis(
          viewer,
          workspaceId,
          scope.projectId,
          scope.dateRange.fromDate,
          scope.dateRange.toDate,
        );
        return {
          kind:      'project' as const,
          dateRange: scope.dateRange,
          projectId: scope.projectId,
          data:      data as unknown as Record<string, unknown>,
          // Project KPI service already applies consent projection internally.
          consentNote: 'consent_projected_at_creation',
        };
      }

      case 'individual': {
        // Individual view: ConsentGuard must grant 'full' for the subject at creation
        // time. If it returns 'aggregate_only', we project accordingly.
        const decisionMap = await this.deps.consentGuard.buildDecisionMap(
          viewer,
          [scope.membershipId as MembershipId],
          'metrics',
        );
        const decision = decisionMap.get(scope.membershipId as MembershipId);

        if (!decision || decision === 'blocked') {
          throw new AppError('CONSENT_NOT_GRANTED', { membershipId: scope.membershipId });
        }

        if (decision === 'aggregate_only') {
          // Individual snapshot of a non-consented developer returns aggregate-only
          // form. This mirrors what the live dashboard returns (Rules §4.3).
          return {
            kind:         'individual' as const,
            dateRange:    scope.dateRange,
            membershipId: scope.membershipId,
            data:         null,
            consentNote:  'aggregate_only_non_consented',
          };
        }

        const data = await this.deps.individualKpisSvc.getIndividualKpis(
          viewer,
          workspaceId,
          scope.membershipId as MembershipId,
          scope.dateRange.fromDate,
          scope.dateRange.toDate,
        );
        return {
          kind:         'individual' as const,
          dateRange:    scope.dateRange,
          membershipId: scope.membershipId,
          data:         data as unknown as Record<string, unknown>,
          consentNote:  'full_consent_at_creation',
        };
      }
    }
  }

  /** Write view audit + increment counter. Non-fatal — caller wraps in catch. */
  async #recordView(snapshotId: SnapshotId, workspaceId: WorkspaceId): Promise<void> {
    await Promise.all([
      this.deps.snapshotsRepo.markViewed(snapshotId),
      this.deps.withTransaction(async (tx) => {
        await this.deps.auditRepo.insert({
          workspaceId,
          actorUserId:  null,   // public endpoint — no authenticated actor
          actionType:   AuditActionType.SNAPSHOT_VIEWED,
          targetType:   'snapshot',
          targetId:     snapshotId,
          priorState:   null,
          newState:     null,
          metadata:     {},
        }, tx);
      }),
    ]);
  }
}
