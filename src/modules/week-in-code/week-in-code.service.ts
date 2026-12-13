/**
 * week-in-code.service.ts — Module 9.2 My Week in Code (PRD §9.2).
 *
 * Orchestrates: latest narrative read, week metrics, streak badge,
 * health nudge, share image generation + rate limiting.
 *
 * Privacy:
 *   - Developer-self only: membership_id resolved from session.
 *   - Growth plan only: FEATURE_NOT_IN_PLAN thrown otherwise.
 *   - Manager visibility of the narrative is governed separately by
 *     ai_narrative_consent (Module 6.3) — not enforced here.
 *   - No ConsentGuard applied (developer viewing own data).
 *
 * Rules §5.4.3 — object storage upload happens BEFORE the DB transaction.
 * Rules §4.7.1 — audit log written in same transaction as share record.
 * Rules §9.11  — AI failure (no narrative) does not block the response;
 *                latestNarrative is returned as null in that case.
 *
 * @example
 * // GET /api/v1/workspaces/:workspaceId/me/week-in-code
 * const data = await service.getWeekInCode(userId, workspaceId);
 * // => { latestNarrative: '...', weekMetrics: {...}, streakBadge: {...}, ... }
 *
 * @example
 * // POST /api/v1/workspaces/:workspaceId/me/week-in-code/share
 * const result = await service.createShareImage(userId, workspaceId);
 * // => { shareId: 'uuid', signedUrl: '...', expiresAt: '...' }
 */

import { randomUUID }                from 'crypto';
import { AppError }                  from '../../shared/errors/codes.js';
import { toUserId, toWorkspaceId, toMembershipId } from '../../shared/types/branded.js';
import type { UserId, WorkspaceId, MembershipId }  from '../../shared/types/branded.js';
import type { AuditRepository }      from '../audit/audit.repository.js';
import type { WeekInCodeRepository } from './week-in-code.repository.js';
import type {
  WeekInCodeResponse,
  ShareImageResponse,
  WeekMetrics,
  StreakBadge,
  HealthSignalNudge,
  NarrativeRow,
  WeekAggregatesRow,
  HealthNudgeRow,
  ShareRow,
} from './week-in-code.schemas.js';
import type { DatabaseTransaction } from '../../shared/db/types.js';

// ---------------------------------------------------------------------------
// Storage interface — extended with signing for share images.
// (Base StorageService is defined in workspaces.service.ts.)
// ---------------------------------------------------------------------------

export interface ShareStorageService {
  /** Upload rendered image buffer, return the signed URL and expiry. */
  uploadAndSign(options: {
    key:         string;
    buffer:      Buffer;
    contentType: string;
    /** TTL for the signed URL in seconds.  Default: 30 days. */
    ttlSeconds?: number;
  }): Promise<{ signedUrl: string; expiresAt: Date; objectKey: string }>;
}

// ---------------------------------------------------------------------------
// Image renderer interface — swappable (headless browser / canvas / etc.)
// ---------------------------------------------------------------------------

export interface ImageRenderer {
  /** Render a share card and return a PNG buffer. */
  renderShareCard(options: {
    narrative:    string;
    busiestDay:   string | null;
    currentStreak: number;
    weekStart:    string;
  }): Promise<Buffer>;
}

// ---------------------------------------------------------------------------
// Deps type (Rules §7.4 — dependency injection via constructor bag)
// ---------------------------------------------------------------------------

export interface WeekInCodeServiceDeps {
  repo:            WeekInCodeRepository;
  auditRepo:       AuditRepository;
  storageService:  ShareStorageService;
  imageRenderer:   ImageRenderer;
  planResolver:    { resolvePlan(workspaceId: WorkspaceId): Promise<'free' | 'starter' | 'growth'> };
  withTransaction: DatabaseTransaction;
}

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const SHARE_DAILY_LIMIT  = 5;
const SIGNED_URL_TTL_SEC = 30 * 24 * 60 * 60; // 30 days

// ---------------------------------------------------------------------------
// Service
// ---------------------------------------------------------------------------

export class WeekInCodeService {
  constructor(private readonly deps: WeekInCodeServiceDeps) {}

  // ── Private helpers ───────────────────────────────────────────────────────

  async #assertGrowthPlan(workspaceId: WorkspaceId): Promise<void> {
    const plan = await this.deps.planResolver.resolvePlan(workspaceId);
    if (plan !== 'growth') {
      throw new AppError('FEATURE_NOT_IN_PLAN', { upgrade_to: 'growth' });
    }
  }

  async #resolveMembership(userId: UserId, workspaceId: WorkspaceId): Promise<MembershipId> {
    const membershipId = await this.deps.repo.findMembershipId(userId, workspaceId);
    if (!membershipId) throw new AppError('MEMBERSHIP_NOT_FOUND');
    return membershipId;
  }

  // ── GET /me/week-in-code ─────────────────────────────────────────────────

  /**
   * Assembles the full "My Week in Code" response.
   *
   * All reads run in parallel (Rules §5.4.2 — no unnecessary sequential I/O).
   * Missing data (no narrative yet) is null, never an error (Rules §9.11).
   *
   * @example
   * const resp = await service.getWeekInCode(userId, workspaceId);
   * // => { latestNarrative: '...', weekMetrics: { weekStart: '2026-06-29', commits: 18, ... }, ... }
   */
  async getWeekInCode(
    userId:      UserId,
    workspaceId: WorkspaceId,
  ): Promise<WeekInCodeResponse> {
    await this.#assertGrowthPlan(workspaceId);
    const membershipId = await this.#resolveMembership(userId, workspaceId);

    // All reads are independent — run in parallel.
    const [narrativeRow, aggregatesRow, nudgeRows] = await Promise.all([
      this.deps.repo.getLatestNarrative(membershipId, workspaceId),
      this.deps.repo.getWeekAggregates(membershipId, workspaceId),
      this.deps.repo.getHealthNudges(membershipId, workspaceId),
    ]);

    // Fetch latest share for the current week (needs week_start from aggregates).
    let latestShare: ShareRow | null = null;
    if (aggregatesRow) {
      latestShare = await this.deps.repo.getLatestShare(membershipId, aggregatesRow.week_start);
    }

    return {
      latestNarrative:    narrativeRow?.narrative_text ?? null,
      weekMetrics:        aggregatesRow ? this.#buildWeekMetrics(aggregatesRow) : null,
      streakBadge:        aggregatesRow ? this.#buildStreakBadge(aggregatesRow) : null,
      healthSignalNudges: nudgeRows.slice(0, 2).map(this.#buildNudge),
      shareImageUrl:      latestShare?.signed_url ?? null,
    };
  }

  // ── POST /me/week-in-code/share ───────────────────────────────────────────

  /**
   * Generates a shareable image card and stores the signed URL.
   *
   * Order of operations (Rules §5.4.3 — no I/O inside DB tx):
   *   1. Rate-limit check.
   *   2. Render image (outside tx).
   *   3. Upload to object storage (outside tx).
   *   4. Open transaction: INSERT week_in_code_shares + INSERT audit_log.
   *
   * @example
   * const result = await service.createShareImage(userId, workspaceId);
   * // => { shareId: 'uuid', signedUrl: 'https://...', expiresAt: '2026-08-02T...' }
   */
  async createShareImage(
    userId:      UserId,
    workspaceId: WorkspaceId,
  ): Promise<ShareImageResponse> {
    await this.#assertGrowthPlan(workspaceId);
    const membershipId = await this.#resolveMembership(userId, workspaceId);

    // 1. Rate limit check (5 per day per user)
    const todayUtc = new Date().toISOString().slice(0, 10); // 'YYYY-MM-DD'
    const shareCount = await this.deps.repo.countSharesToday(membershipId, todayUtc);
    if (shareCount >= SHARE_DAILY_LIMIT) {
      throw new AppError('WEEK_IN_CODE_SHARE_RATE_LIMIT');
    }

    // 2. Fetch the narrative + aggregates we need to render the card.
    const [narrativeRow, aggregatesRow] = await Promise.all([
      this.deps.repo.getLatestNarrative(membershipId, workspaceId),
      this.deps.repo.getWeekAggregates(membershipId, workspaceId),
    ]);

    if (!narrativeRow) throw new AppError('WEEKLY_NARRATIVE_NOT_FOUND');

    // 3. Render image (outside tx — I/O).
    const imageBuffer = await this.deps.imageRenderer.renderShareCard({
      narrative:     narrativeRow.narrative_text,
      busiestDay:    aggregatesRow?.busiest_day ?? null,
      currentStreak: aggregatesRow?.streak_count ?? 0,
      weekStart:     narrativeRow.week_start,
    });

    // 4. Upload + get signed URL (outside tx).
    const objectKey = `shares/${membershipId}/${randomUUID()}.png`;
    const { signedUrl, expiresAt } = await this.deps.storageService.uploadAndSign({
      key:         objectKey,
      buffer:      imageBuffer,
      contentType: 'image/png',
      ttlSeconds:  SIGNED_URL_TTL_SEC,
    });

    // 5. Persist in a transaction with audit log (Rules §4.7.1).
    const shareRow = await this.deps.withTransaction(async (tx) => {
      const row = await this.deps.repo.insertShare(
        membershipId,
        narrativeRow.week_start,
        objectKey,
        signedUrl,
        expiresAt,
        tx,
      );

      await this.deps.auditRepo.insert(
        {
          workspaceId,
          actorUserId:  userId,
          actionType:   'week_in_code.share_created',
          targetType:   'week_in_code_share',
          targetId:     row.id,
          priorState:   null,
          newState:     null,
          metadata: {
            weekStart:  narrativeRow.week_start,
            objectKey,
          },
        },
        tx,
      );

      return row;
    });

    return {
      shareId:   shareRow.id,
      signedUrl: shareRow.signed_url,
      expiresAt: shareRow.signed_url_expires_at.toISOString(),
    };
  }

  // ── Row mappers (pure — no I/O) ───────────────────────────────────────────

  #buildWeekMetrics(row: WeekAggregatesRow): WeekMetrics {
    return {
      weekStart:             row.week_start,
      commits:               row.commits,
      busiestDay:            row.busiest_day ?? null,
      mostActiveProjectId:   row.busiest_project_id ?? null,
      mostActiveProjectName: row.busiest_project_name ?? null,
    };
  }

  #buildStreakBadge(row: WeekAggregatesRow): StreakBadge {
    return {
      earned:        row.streak_count >= 5,
      currentStreak: row.streak_count,
    };
  }

  #buildNudge(row: HealthNudgeRow): HealthSignalNudge {
    return {
      type:    row.type as 'late_night_pattern' | 'weekend_pattern',
      message: row.body,
    };
  }
}
