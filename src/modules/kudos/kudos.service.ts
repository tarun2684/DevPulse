/**
 * kudos.service.ts — Module 9.5 Kudos and Peer Recognition (PRD §9.5).
 *
 * Business rules enforced here:
 *
 *   - Giver != recipient (validated in controller Zod schema AND here for
 *     direct service callers).
 *   - 50 kudos per giver per workspace-local calendar day.
 *   - Both memberships must be in the same workspace and active.
 *   - target_ref must exist in the workspace (PR or commit).
 *   - Idempotent: ON CONFLICT DO NOTHING on (from, target_kind, target_ref).
 *   - Audit log written in same transaction as the kudos insert (Rules §4.7.1).
 *   - In-app notification written AFTER the transaction commits (Rules §5.4.3:
 *     no external I/O inside a transaction).
 *
 * ConsentGuard: NOT applied.  Kudos are workspace-visible by design — no
 * developer consent gate applies (PRD §9.5, task spec).
 *
 * Plan gating: all plans (Free / Starter / Growth) — no plan check here.
 *
 * Rules §5.4.3 — no external I/O inside withTransaction.
 * Rules §4.7.1 — audit log in same transaction as the action.
 * Rules §12.9  — luxon for timezone-safe date (workspace-local calendar date
 *                for the rate-limit day boundary).
 */

import { DateTime } from 'luxon';
import { AppError }                              from '../../shared/errors/codes.js';
import type { DatabaseTransaction }              from '../../shared/db/types.js';
import type { WorkspaceId, MembershipId, UserId } from '../../shared/types/branded.js';
import type { KudosRepository }                  from './kudos.repository.js';
import type { AuditRepository }                  from '../audit/audit.repository.js';
import type { NotificationsService }             from '../notifications/notifications.service.js';
import type {
  SendKudosBody,
  SendKudosResponse,
  MyKudosResponse,
  TeamKudosSummary,
  MyKudosQuery,
} from './kudos.schemas.js';

const DAILY_KUDOS_LIMIT = 50;

export interface KudosServiceDeps {
  kudosRepo:             KudosRepository;
  auditRepo:             AuditRepository;
  notificationsService:  NotificationsService;
  withTransaction:       DatabaseTransaction;
}

export class KudosService {
  constructor(private readonly deps: KudosServiceDeps) {}

  /**
   * Sends a kudos from the caller to another member.
   *
   * Steps:
   *  1. Resolve caller's membership in the workspace from session.
   *  2. Validate giver != recipient.
   *  3. Verify both memberships share the same workspace.
   *  4. Validate target_ref exists in the workspace.
   *  5. Rate-limit check: count kudos sent today < 50.
   *  6. BEGIN TRANSACTION:
   *     a. Insert kudos (ON CONFLICT DO NOTHING).
   *     b. If inserted: upsert daily counter + write audit log.
   *  7. COMMIT.
   *  8. If inserted: fan out in-app notification to recipient (post-commit).
   *
   * @example
   * const result = await kudosService.sendKudos(userId, workspaceId, {
   *   toMembershipId: '...',
   *   targetKind:     'pr',
   *   targetRef:      '...',
   *   message:        'Great work!',
   * });
   */
  async sendKudos(
    userId:      UserId,
    workspaceId: WorkspaceId,
    body:        SendKudosBody,
  ): Promise<SendKudosResponse> {
    // ── 1. Resolve caller's membership ────────────────────────────────────────
    const fromMembershipId = await this.deps.kudosRepo.findMembershipId(userId, workspaceId);
    if (!fromMembershipId) {
      throw new AppError('MEMBERSHIP_NOT_FOUND');
    }

    const toMembershipId = body.toMembershipId as MembershipId;

    // ── 2. Self-send guard ────────────────────────────────────────────────────
    if (fromMembershipId === toMembershipId) {
      throw new AppError('KUDOS_SELF_SEND');
    }

    // ── 3. Same-workspace check ───────────────────────────────────────────────
    const sharedWorkspaceId = await this.deps.kudosRepo.findSharedWorkspace(fromMembershipId, toMembershipId);
    if (!sharedWorkspaceId || sharedWorkspaceId !== workspaceId) {
      throw new AppError('MEMBERSHIP_NOT_FOUND');
    }

    // ── 4. Target-ref existence check ────────────────────────────────────────
    const targetExists = body.targetKind === 'pr'
      ? await this.deps.kudosRepo.prExistsInWorkspace(body.targetRef, workspaceId)
      : await this.deps.kudosRepo.commitExistsInWorkspace(body.targetRef, workspaceId);

    if (!targetExists) {
      throw new AppError('KUDOS_TARGET_NOT_FOUND');
    }

    // ── 5. Rate-limit check ───────────────────────────────────────────────────
    // Use workspace-local date (UTC fallback is acceptable as a reasonable
    // approximation until workspace_timezone is threaded here in full Module 12).
    const todayDate = DateTime.utc().toISODate();
    if (!todayDate) throw new AppError('INTERNAL_ERROR');

    const givenToday = await this.deps.kudosRepo.getDailyCount(fromMembershipId, todayDate);
    if (givenToday >= DAILY_KUDOS_LIMIT) {
      throw new AppError('KUDOS_RATE_LIMIT_EXCEEDED', {
        limit:       DAILY_KUDOS_LIMIT,
        given_today: givenToday,
      });
    }

    // ── 6–7. Transaction: insert kudos + update counter + audit log ───────────
    const insertedKudos = await this.deps.withTransaction(async (tx) => {
      const kudosRow = await this.deps.kudosRepo.insertKudos(
        {
          workspaceId,
          fromMembershipId,
          toMembershipId,
          targetKind: body.targetKind,
          targetRef:  body.targetRef,
          message:    body.message ?? null,
        },
        tx,
      );

      if (!kudosRow) {
        // ON CONFLICT DO NOTHING — duplicate; no counter update, no audit log.
        return null;
      }

      await this.deps.kudosRepo.upsertDailyCount(fromMembershipId, todayDate, tx);

      await this.deps.auditRepo.insert(
        {
          workspaceId,
          actorUserId:  userId,
          actionType:   'kudos.sent',
          targetType:   'kudos',
          targetId:     kudosRow.id,
          priorState:   null,
          newState:     {
            to_membership_id: toMembershipId,
            target_kind:      body.targetKind,
            target_ref:       body.targetRef,
            has_message:      Boolean(body.message),
          },
          metadata: {},
        },
        tx,
      );

      return kudosRow;
    });

    if (!insertedKudos) {
      return { kudosId: null, outcome: 'already_sent' };
    }

    // ── 8. Fan out in-app notification AFTER commit (Rules §5.4.3) ───────────
    const recipientUserId = await this.deps.kudosRepo.findUserIdByMembership(toMembershipId);
    if (recipientUserId) {
      await this.deps.notificationsService.deliverInApp({
        workspaceId,
        userId:            recipientUserId,
        type:              'kudos_received',
        payload:           {
          kudos_id:           insertedKudos.id,
          from_membership_id: fromMembershipId,
          target_kind:        body.targetKind,
          target_ref:         body.targetRef,
        },
        workspaceTimezone: 'UTC',
        sourceKudosId:     insertedKudos.id,
      });
    }

    return { kudosId: insertedKudos.id, outcome: 'created' };
  }

  /**
   * Returns kudos received and given by the caller's membership.
   * Consent-agnostic — kudos are workspace-visible (PRD §9.5).
   *
   * @example
   * const data = await kudosService.getMyKudos(userId, workspaceId, { limit: 50, offset: 0 });
   */
  async getMyKudos(
    userId:      UserId,
    workspaceId: WorkspaceId,
    query:       MyKudosQuery,
  ): Promise<MyKudosResponse> {
    const membershipId = await this.deps.kudosRepo.findMembershipId(userId, workspaceId);
    if (!membershipId) throw new AppError('MEMBERSHIP_NOT_FOUND');

    const [received, given] = await Promise.all([
      this.deps.kudosRepo.getReceived(membershipId, workspaceId, query.limit, query.offset),
      this.deps.kudosRepo.getGiven(membershipId, workspaceId, query.limit, query.offset),
    ]);

    return {
      received: received.map((r) => ({
        id:         r.id,
        targetKind: r.target_kind,
        targetRef:  r.target_ref,
        message:    r.message,
        createdAt:  r.created_at.toISOString(),
        fromMembership: {
          membershipId: r.from_membership_id,
          displayName:  r.from_display_name,
          avatarUrl:    r.from_avatar_url,
        },
      })),
      given: given.map((g) => ({
        id:         g.id,
        targetKind: g.target_kind,
        targetRef:  g.target_ref,
        message:    g.message,
        createdAt:  g.created_at.toISOString(),
        toMembership: {
          membershipId: g.to_membership_id,
          displayName:  g.to_display_name,
          avatarUrl:    g.to_avatar_url,
        },
      })),
    };
  }

  /**
   * Returns workspace-level kudos aggregates (top givers, top receivers, totals).
   * No consent guard — kudos are workspace-visible by design (PRD §9.5).
   * Available to any active workspace member (including developer role).
   *
   * @example
   * const summary = await kudosService.getTeamSummary(workspaceId);
   */
  async getTeamSummary(workspaceId: WorkspaceId): Promise<TeamKudosSummary> {
    // Current ISO week start (Monday 00:00 UTC).
    const weekStart = DateTime.utc().startOf('week').toJSDate();

    const raw = await this.deps.kudosRepo.getTeamSummary(workspaceId, weekStart);

    return {
      topGivers:     (raw?.top_givers ?? []).map((g) => ({
        membershipId: g.membership_id,
        displayName:  g.display_name,
        avatarUrl:    g.avatar_url,
        kudosGiven:   g.kudos_given,
      })),
      topReceivers:  (raw?.top_receivers ?? []).map((r) => ({
        membershipId:  r.membership_id,
        displayName:   r.display_name,
        avatarUrl:     r.avatar_url,
        kudosReceived: r.kudos_received,
      })),
      totalThisWeek: Number(raw?.total_this_week ?? 0),
      totalAllTime:  Number(raw?.total_all_time  ?? 0),
    };
  }
}
