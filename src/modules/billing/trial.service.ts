/**
 * trial.service.ts — Business logic for Module 12.2 Trial.
 *
 * Responsibilities:
 *   startTrial()      — Start 14-day Growth trial for a free workspace.
 *   expireOneTrial()  — Downgrade one expired trial workspace to free.
 *   expireTrials()    — Called by hourly worker: finds + expires all stale trials.
 *
 * Design:
 *   Rules §5.4.2: SERIALIZABLE isolation for startTrial + expireOneTrial.
 *   Rules §5.4.3: no external I/O inside transactions.
 *   Rules §13.8: audit log in the same transaction as the state change.
 *   BullMQ delayed jobs for trial reminders (enqueued AFTER the TX commits —
 *   BullMQ is external to the DB).
 *   PlanGuard already treats status='trialing' as Growth (via BillingPlanResolver);
 *   no special casing needed here.
 */

import type { Queue }                from 'bullmq';
import type { BillingRepository }    from './billing.repository.js';
import type { AuditLogRepository }   from '../../shared/audit/audit-log.repository.js';
import type { DatabaseClient }       from '../../shared/db/types.js';
import type { WorkspaceId, UserId }  from '../../shared/types/branded.js';
import { AppError }                  from '../../shared/errors/codes.js';

/** 14-day trial duration in milliseconds. */
const TRIAL_DURATION_MS = 14 * 24 * 60 * 60 * 1000;

/** 7-day reminder: sent at trial_ends_at - 7 days. */
const REMINDER_7D_OFFSET_MS = 7 * 24 * 60 * 60 * 1000;

/** 2-day warning: sent at trial_ends_at - 2 days. */
const WARNING_2D_OFFSET_MS = 2 * 24 * 60 * 60 * 1000;

export interface TrialServiceDeps {
  billingRepo: BillingRepository;
  auditLog:    AuditLogRepository;
  db:          DatabaseClient;
  /** BullMQ queue for notification jobs (billing.trial_reminder_*). */
  notifQueue:  Queue;
  logger: {
    info:  (m: string, ctx?: object) => void;
    warn:  (m: string, ctx?: object) => void;
    error: (m: string, ctx?: object) => void;
  };
}

export class TrialService {
  constructor(private readonly deps: TrialServiceDeps) {}

  // ── startTrial ─────────────────────────────────────────────────────────────

  /**
   * Starts a 14-day Growth trial for a free workspace.
   *
   * Preconditions (enforced in SQL WHERE + explicit pre-check):
   *   - plan = 'free' AND trial_used = false
   *   - workspace must exist (enforced by FK on workspace_billing)
   *
   * On success (all in a SERIALIZABLE TX):
   *   - Sets plan='growth', status='trialing', trial_ends_at=now()+14d, trial_used=true
   *   - Writes audit log 'billing.trial_started'
   *
   * Post-TX (no external I/O inside TX per Rules §5.4.3):
   *   - Enqueues TRIAL_7_DAY_REMINDER delayed job (fires at trial_ends_at - 7d)
   *   - Enqueues TRIAL_2_DAY_WARNING delayed job (fires at trial_ends_at - 2d)
   *
   * @example
   * const { trialEndsAt } = await trialService.startTrial(workspaceId, actorUserId);
   */
  async startTrial(
    workspaceId: WorkspaceId,
    actorUserId: UserId,
  ): Promise<{ trialEndsAt: Date }> {
    const now         = new Date();
    const trialEndsAt = new Date(now.getTime() + TRIAL_DURATION_MS);

    // Pre-check outside TX for a clear error (the SQL WHERE also enforces this,
    // but a pre-check gives a specific error code without a round-trip TX).
    const existing = await this.deps.billingRepo.find(workspaceId);
    if (existing?.trial_used) {
      throw new AppError('TRIAL_ALREADY_USED', { workspaceId });
    }
    if (existing && existing.plan !== 'free') {
      throw new AppError('TRIAL_NOT_ELIGIBLE', { workspaceId, plan: existing.plan });
    }

    let updatedRow: { trialEndsAt: Date } | null = null;

    await this.deps.db.transaction(async (tx: DatabaseClient) => {
      const row = await this.deps.billingRepo.startTrial(workspaceId, trialEndsAt, tx);

      if (!row) {
        // Race: another request beat us. Re-read to determine the right error.
        const current = await this.deps.billingRepo.find(workspaceId, tx);
        if (current?.trial_used) {
          throw new AppError('TRIAL_ALREADY_USED', { workspaceId });
        }
        throw new AppError('TRIAL_NOT_ELIGIBLE', { workspaceId });
      }

      await this.deps.auditLog.insert({
        workspaceId,
        actorUserId,
        action:     'billing.trial_started',
        targetType: 'workspace',
        targetId:   workspaceId,
        payload:    { trialEndsAt: trialEndsAt.toISOString() },
      }, tx);

      updatedRow = { trialEndsAt: row.trial_ends_at! };
    }, { isolationLevel: 'SERIALIZABLE' });

    // ── Post-TX: enqueue delayed reminder jobs ──────────────────────────────
    // Rules §5.4.3: BullMQ is external I/O — must not be inside the TX.
    // Use the DB-persisted trial_ends_at (updatedRow), not the locally computed
    // value — they can differ, e.g. under test doubles or future logic that
    // adjusts trial length server-side.
    await this.enqueueTrialReminders(workspaceId, updatedRow!.trialEndsAt);

    this.deps.logger.info('billing.trial.started', {
      workspaceId,
      trialEndsAt: updatedRow!.trialEndsAt.toISOString(),
    });

    return updatedRow!;
  }

  // ── expireOneTrial ─────────────────────────────────────────────────────────

  /**
   * Downgrades a single expired trial workspace to plan='free', status='active'.
   * Idempotent — safe to call twice on the same workspace (SQL WHERE guards it).
   * Returns true if the downgrade was applied, false if already done.
   *
   * Called by expireTrials() for each workspace returned by findTrialingExpired().
   */
  async expireOneTrial(workspaceId: WorkspaceId): Promise<boolean> {
    let applied = false;

    await this.deps.db.transaction(async (tx: DatabaseClient) => {
      const row = await this.deps.billingRepo.expireTrial(workspaceId, tx);

      if (!row) {
        // Already expired by a concurrent worker — idempotent skip.
        return;
      }

      await this.deps.auditLog.insert({
        workspaceId,
        actorUserId: null,
        action:      'billing.trial_expired_downgrade',
        targetType:  'workspace',
        targetId:    workspaceId,
        payload:     { trialEndsAt: row.trial_ends_at?.toISOString() ?? null },
      }, tx);

      applied = true;
    }, { isolationLevel: 'SERIALIZABLE' });

    if (applied) {
      // Enqueue TRIAL_EXPIRED notification post-TX.
      await this.deps.notifQueue.add('billing.trial_expired', {
        workspaceId,
        notificationType: 'TRIAL_EXPIRED',
        payload: { upgradeUrl: `/workspaces/${workspaceId}/billing/plans` },
      });

      this.deps.logger.info('billing.trial.expired', { workspaceId });
    }

    return applied;
  }

  // ── expireTrials ───────────────────────────────────────────────────────────

  /**
   * Finds and expires all stale trial workspaces. Called hourly by the
   * billing.trial_expiry_check BullMQ worker.
   *
   * Each workspace is expired in its own SERIALIZABLE TX so a failure in one
   * does not roll back the others.
   *
   * Returns the count of workspaces actually downgraded.
   */
  async expireTrials(): Promise<number> {
    const workspaceIds = await this.deps.billingRepo.findTrialingExpired();

    if (workspaceIds.length === 0) return 0;

    this.deps.logger.info('billing.trial.expiry_run', { count: workspaceIds.length });

    let downgradedCount = 0;
    for (const id of workspaceIds) {
      try {
        const applied = await this.expireOneTrial(id);
        if (applied) downgradedCount++;
      } catch (err) {
        this.deps.logger.error('billing.trial.expiry_error', {
          workspaceId: id,
          error: err instanceof Error ? err.message : String(err),
        });
        // Continue processing remaining workspaces — don't let one failure
        // block the rest (Rules §12.4 graceful degradation).
      }
    }

    this.deps.logger.info('billing.trial.expiry_done', {
      found:       workspaceIds.length,
      downgraded:  downgradedCount,
    });

    return downgradedCount;
  }

  // ── helpers ────────────────────────────────────────────────────────────────

  private async enqueueTrialReminders(
    workspaceId:  WorkspaceId,
    trialEndsAt:  Date,
  ): Promise<void> {
    const now     = Date.now();
    const endMs   = trialEndsAt.getTime();

    const delay7d = endMs - REMINDER_7D_OFFSET_MS - now;
    const delay2d = endMs - WARNING_2D_OFFSET_MS - now;

    // Only enqueue if the delay is positive — if the trial ends in < 7 or < 2
    // days (edge case: backfilled or manually triggered trial), skip the
    // reminder that would fire in the past.
    if (delay7d > 0) {
      await this.deps.notifQueue.add(
        'billing.trial_7day_reminder',
        {
          workspaceId,
          notificationType: 'TRIAL_7_DAY_REMINDER',
          payload: { trialEndsAt: trialEndsAt.toISOString() },
        },
        { delay: delay7d },
      );
    }

    if (delay2d > 0) {
      await this.deps.notifQueue.add(
        'billing.trial_2day_warning',
        {
          workspaceId,
          notificationType: 'TRIAL_2_DAY_WARNING',
          payload: {
            trialEndsAt:  trialEndsAt.toISOString(),
            upgradeUrl:   `/workspaces/${workspaceId}/billing/plans`,
          },
        },
        { delay: delay2d },
      );
    }
  }
}
