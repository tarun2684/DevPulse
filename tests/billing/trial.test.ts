/**
 * trial.test.ts — Release-blocking tests for Module 12.2 Trial.
 *
 * Coverage:
 *   1.  startTrial — success: plan=growth, status=trialing, audit written, 2 BullMQ jobs enqueued
 *   2.  startTrial — already on trial (trial_used=true) → TRIAL_ALREADY_USED
 *   3.  startTrial — on paid plan (starter/growth) → TRIAL_NOT_ELIGIBLE
 *   4.  startTrial — concurrent race: SQL returns null → TRIAL_ALREADY_USED
 *   5.  startTrial — 7-day reminder job NOT enqueued when trial ends < 7 days away
 *   6.  startTrial — 2-day reminder job NOT enqueued when trial ends < 2 days away
 *   7.  expireOneTrial — success: plan=free, status=active, audit written, TRIAL_EXPIRED enqueued
 *   8.  expireOneTrial — idempotent: SQL returns null (already expired) → returns false, no notif
 *   9.  expireTrials — processes multiple workspaces, continues after single failure
 *  10.  expireTrials — no expired workspaces → returns 0, no side effects
 *  11.  Plan capability during trial: trialing status = Growth capabilities (PlanGuard contract)
 *  12.  trial_used invariant: after expiry, trial_used remains true (no re-trial)
 */

import { describe, it, expect, vi, beforeEach, type Mock } from 'vitest';
import { TrialService }        from '../../src/modules/billing/trial.service.js';
import { AppError }            from '../../src/shared/errors/codes.js';
import { hasCapability }       from '../../src/modules/billing/plans.js';
import type { TrialServiceDeps } from '../../src/modules/billing/trial.service.js';
import type { WorkspaceId, UserId } from '../../src/shared/types/branded.js';

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const WS_ID   = 'ws-trial-111' as WorkspaceId;
const USER_ID = 'usr-admin-222' as UserId;

const NOW     = new Date('2026-07-10T10:00:00Z');
const TRIAL_END = new Date(NOW.getTime() + 14 * 24 * 60 * 60 * 1000); // +14d

function makeFreeRow(overrides: Record<string, unknown> = {}) {
  return {
    workspace_id:           WS_ID,
    plan:                   'free',
    status:                 'active',
    billing_interval:       null,
    stripe_customer_id:     null,
    stripe_subscription_id: null,
    trial_ends_at:          null,
    trial_used:             false,
    current_period_start:   null,
    current_period_end:     null,
    grace_until:            null,
    canceled_at:            null,
    created_at:             NOW,
    updated_at:             NOW,
    ...overrides,
  };
}

function makeTrialingRow(overrides: Record<string, unknown> = {}) {
  return makeFreeRow({
    plan:         'growth',
    status:       'trialing',
    trial_ends_at: TRIAL_END,
    trial_used:   true,
    ...overrides,
  });
}

// ---------------------------------------------------------------------------
// Fake builders
// ---------------------------------------------------------------------------

function makeDeps(overrides: Partial<TrialServiceDeps> = {}): {
  deps:        TrialServiceDeps;
  billingRepo: Record<string, Mock>;
  auditLog:    Record<string, Mock>;
  notifQueue:  Record<string, Mock>;
  db:          Record<string, Mock>;
} {
  const billingRepo = {
    find:               vi.fn().mockResolvedValue(null),
    startTrial:         vi.fn().mockResolvedValue(makeTrialingRow()),
    findTrialingExpired: vi.fn().mockResolvedValue([]),
    expireTrial:        vi.fn().mockResolvedValue(null),
  };
  const auditLog = {
    insert: vi.fn().mockResolvedValue(undefined),
  };
  const notifQueue = {
    add: vi.fn().mockResolvedValue({ id: 'job-1' }),
  };
  const db = {
    transaction: vi.fn().mockImplementation(async (fn: (tx: unknown) => Promise<unknown>) => fn({})),
  };

  return {
    deps: {
      billingRepo: billingRepo as never,
      auditLog:    auditLog as never,
      db:          db as never,
      notifQueue:  notifQueue as never,
      logger:      { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
      ...overrides,
    },
    billingRepo,
    auditLog,
    notifQueue,
    db,
  };
}

// ---------------------------------------------------------------------------
// 1. startTrial — success
// ---------------------------------------------------------------------------

describe('TrialService.startTrial — success', () => {
  it('returns trialEndsAt and calls billingRepo.startTrial with workspaceId', async () => {
    const { deps, billingRepo } = makeDeps();
    (billingRepo.find as Mock).mockResolvedValue(makeFreeRow());
    (billingRepo.startTrial as Mock).mockResolvedValue(makeTrialingRow({ trial_ends_at: TRIAL_END }));

    const svc    = new TrialService(deps);
    const result = await svc.startTrial(WS_ID, USER_ID);

    expect(result.trialEndsAt).toBeInstanceOf(Date);
    expect((billingRepo.startTrial as Mock)).toHaveBeenCalledOnce();
    const [passedId, passedDate] = (billingRepo.startTrial as Mock).mock.calls[0];
    expect(passedId).toBe(WS_ID);
    expect(passedDate).toBeInstanceOf(Date);
    // Should be approximately 14 days from now.
    const diffDays = (passedDate.getTime() - Date.now()) / (24 * 60 * 60 * 1000);
    expect(diffDays).toBeGreaterThan(13.9);
    expect(diffDays).toBeLessThan(14.1);
  });

  it('writes audit log entry billing.trial_started inside the transaction', async () => {
    const { deps, billingRepo, auditLog } = makeDeps();
    (billingRepo.find as Mock).mockResolvedValue(makeFreeRow());
    (billingRepo.startTrial as Mock).mockResolvedValue(makeTrialingRow({ trial_ends_at: TRIAL_END }));

    await new TrialService(deps).startTrial(WS_ID, USER_ID);

    expect((auditLog.insert as Mock)).toHaveBeenCalledOnce();
    const auditArgs = (auditLog.insert as Mock).mock.calls[0][0];
    expect(auditArgs.action).toBe('billing.trial_started');
    expect(auditArgs.workspaceId).toBe(WS_ID);
    expect(auditArgs.actorUserId).toBe(USER_ID);
    expect(auditArgs.payload.trialEndsAt).toBeDefined();
  });

  it('enqueues both 7-day and 2-day reminder BullMQ delayed jobs', async () => {
    const { deps, billingRepo, notifQueue } = makeDeps();
    // Use a trial_ends_at relative to the real clock (14 days out) so the
    // reminder delays computed against Date.now() inside the service are
    // positive regardless of when this suite runs.
    const liveTrialEnd = new Date(Date.now() + 14 * 24 * 60 * 60 * 1000);
    (billingRepo.find as Mock).mockResolvedValue(makeFreeRow());
    (billingRepo.startTrial as Mock).mockResolvedValue(makeTrialingRow({ trial_ends_at: liveTrialEnd }));

    await new TrialService(deps).startTrial(WS_ID, USER_ID);

    const calls = (notifQueue.add as Mock).mock.calls;
    // 2 delayed jobs enqueued
    expect(calls).toHaveLength(2);

    const jobNames = calls.map((c: unknown[]) => c[0]);
    expect(jobNames).toContain('billing.trial_7day_reminder');
    expect(jobNames).toContain('billing.trial_2day_warning');

    // Both must have a positive delay
    for (const call of calls) {
      const opts = call[2] as { delay: number };
      expect(opts.delay).toBeGreaterThan(0);
    }
  });
});

// ---------------------------------------------------------------------------
// 2. startTrial — trial_used=true → TRIAL_ALREADY_USED
// ---------------------------------------------------------------------------

describe('TrialService.startTrial — trial already used', () => {
  it('throws TRIAL_ALREADY_USED when trial_used=true', async () => {
    const { deps, billingRepo } = makeDeps();
    (billingRepo.find as Mock).mockResolvedValue(makeFreeRow({ trial_used: true }));

    const svc = new TrialService(deps);
    await expect(svc.startTrial(WS_ID, USER_ID)).rejects.toMatchObject({
      code: 'TRIAL_ALREADY_USED',
    });

    expect((billingRepo.startTrial as Mock)).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// 3. startTrial — paid plan → TRIAL_NOT_ELIGIBLE
// ---------------------------------------------------------------------------

describe('TrialService.startTrial — not eligible', () => {
  it.each(['starter', 'growth'] as const)(
    'throws TRIAL_NOT_ELIGIBLE when plan=%s',
    async (plan) => {
      const { deps, billingRepo } = makeDeps();
      (billingRepo.find as Mock).mockResolvedValue(
        makeFreeRow({ plan, status: 'active', trial_used: false }),
      );

      await expect(new TrialService(deps).startTrial(WS_ID, USER_ID)).rejects.toMatchObject({
        code: 'TRIAL_NOT_ELIGIBLE',
      });

      expect((billingRepo.startTrial as Mock)).not.toHaveBeenCalled();
    },
  );
});

// ---------------------------------------------------------------------------
// 4. startTrial — concurrent race (SQL returns null) → TRIAL_ALREADY_USED
// ---------------------------------------------------------------------------

describe('TrialService.startTrial — concurrent race', () => {
  it('throws TRIAL_ALREADY_USED when SQL returns null due to race condition', async () => {
    const { deps, billingRepo } = makeDeps();
    // Pre-check passes (free + unused).
    (billingRepo.find as Mock)
      .mockResolvedValueOnce(makeFreeRow()) // pre-check read
      .mockResolvedValueOnce(makeFreeRow({ trial_used: true })); // re-read inside TX

    // SQL update returns null (race: another request already set trial_used=true).
    (billingRepo.startTrial as Mock).mockResolvedValue(null);

    await expect(new TrialService(deps).startTrial(WS_ID, USER_ID)).rejects.toMatchObject({
      code: 'TRIAL_ALREADY_USED',
    });
  });
});

// ---------------------------------------------------------------------------
// 5 & 6. Reminder jobs not enqueued when delay would be negative
// ---------------------------------------------------------------------------

describe('TrialService.startTrial — reminder jobs skipped when delay ≤ 0', () => {
  it('skips 7-day reminder when trial ends in less than 7 days', async () => {
    const { deps, billingRepo, notifQueue } = makeDeps();
    (billingRepo.find as Mock).mockResolvedValue(makeFreeRow());

    // Trial ends in 3 days — 7-day reminder would be in the past
    const shortEnd = new Date(Date.now() + 3 * 24 * 60 * 60 * 1000);
    (billingRepo.startTrial as Mock).mockResolvedValue(
      makeTrialingRow({ trial_ends_at: shortEnd }),
    );

    await new TrialService(deps).startTrial(WS_ID, USER_ID);

    const calls = (notifQueue.add as Mock).mock.calls;
    const jobNames = calls.map((c: unknown[]) => c[0]);
    expect(jobNames).not.toContain('billing.trial_7day_reminder');
    // 2-day reminder IS still enqueued (3d > 2d).
    expect(jobNames).toContain('billing.trial_2day_warning');
  });

  it('skips both reminders when trial ends in less than 2 days', async () => {
    const { deps, billingRepo, notifQueue } = makeDeps();
    (billingRepo.find as Mock).mockResolvedValue(makeFreeRow());

    const veryShortEnd = new Date(Date.now() + 1 * 24 * 60 * 60 * 1000);
    (billingRepo.startTrial as Mock).mockResolvedValue(
      makeTrialingRow({ trial_ends_at: veryShortEnd }),
    );

    await new TrialService(deps).startTrial(WS_ID, USER_ID);

    expect((notifQueue.add as Mock)).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// 7. expireOneTrial — success
// ---------------------------------------------------------------------------

describe('TrialService.expireOneTrial — success', () => {
  it('calls expireTrial, writes audit log, enqueues TRIAL_EXPIRED, returns true', async () => {
    const expiredRow = makeTrialingRow({
      plan:         'free',
      status:       'active',
      trial_ends_at: TRIAL_END,
    });

    const { deps, billingRepo, auditLog, notifQueue } = makeDeps();
    (billingRepo.expireTrial as Mock).mockResolvedValue(expiredRow);

    const result = await new TrialService(deps).expireOneTrial(WS_ID);

    expect(result).toBe(true);

    expect((auditLog.insert as Mock)).toHaveBeenCalledOnce();
    expect((auditLog.insert as Mock).mock.calls[0][0].action).toBe(
      'billing.trial_expired_downgrade',
    );

    expect((notifQueue.add as Mock)).toHaveBeenCalledOnce();
    expect((notifQueue.add as Mock).mock.calls[0][0]).toBe('billing.trial_expired');
    expect((notifQueue.add as Mock).mock.calls[0][1].notificationType).toBe('TRIAL_EXPIRED');
  });
});

// ---------------------------------------------------------------------------
// 8. expireOneTrial — idempotent (SQL returns null)
// ---------------------------------------------------------------------------

describe('TrialService.expireOneTrial — already expired (idempotent)', () => {
  it('returns false and skips audit + notification when SQL returns null', async () => {
    const { deps, billingRepo, auditLog, notifQueue } = makeDeps();
    (billingRepo.expireTrial as Mock).mockResolvedValue(null);

    const result = await new TrialService(deps).expireOneTrial(WS_ID);

    expect(result).toBe(false);
    expect((auditLog.insert as Mock)).not.toHaveBeenCalled();
    expect((notifQueue.add as Mock)).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// 9. expireTrials — batch processing + error resilience
// ---------------------------------------------------------------------------

describe('TrialService.expireTrials — batch processing', () => {
  it('processes multiple workspaces and continues after a single failure', async () => {
    const WS2 = 'ws-trial-222' as WorkspaceId;
    const WS3 = 'ws-trial-333' as WorkspaceId;

    const { deps, billingRepo } = makeDeps();
    (billingRepo.findTrialingExpired as Mock).mockResolvedValue([WS_ID, WS2, WS3]);

    const expiredRow = makeTrialingRow({ plan: 'free', status: 'active' });

    (billingRepo.expireTrial as Mock)
      .mockResolvedValueOnce(expiredRow) // WS_ID — success
      .mockRejectedValueOnce(new Error('DB exploded')) // WS2 — failure
      .mockResolvedValueOnce(expiredRow); // WS3 — success

    const count = await new TrialService(deps).expireTrials();

    // WS_ID and WS3 were downgraded; WS2 failed but didn't abort the batch.
    expect(count).toBe(2);
    expect((billingRepo.expireTrial as Mock)).toHaveBeenCalledTimes(3);
  });
});

// ---------------------------------------------------------------------------
// 10. expireTrials — no expired workspaces
// ---------------------------------------------------------------------------

describe('TrialService.expireTrials — no expired workspaces', () => {
  it('returns 0 without calling expireTrial when no trials are expired', async () => {
    const { deps, billingRepo } = makeDeps();
    (billingRepo.findTrialingExpired as Mock).mockResolvedValue([]);

    const count = await new TrialService(deps).expireTrials();

    expect(count).toBe(0);
    expect((billingRepo.expireTrial as Mock)).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// 11. Plan capabilities during trial = Growth capabilities
// ---------------------------------------------------------------------------

describe('Plan capabilities during trial (PlanGuard contract)', () => {
  // This test validates the plans.ts capability map — confirming that
  // Growth capabilities are what we advertise during a trial.
  // The PlanGuard must treat status='trialing' as plan='growth' (wired in
  // BillingPlanResolver.resolvePlan: trialing → returns 'growth').
  it('growth plan has all gated capabilities enabled', () => {
    const growthCaps: Array<Parameters<typeof hasCapability>[1]> = [
      'dailyReports',
      'forecasting',
      'developerPersonalView',
      'nlQuery',
      'pdfExport',
      'scheduledCsvExport',
      'skillProfile',
      'customMetricWeights',
    ];
    for (const cap of growthCaps) {
      expect(hasCapability('growth', cap)).toBe(true);
    }
  });

  it('free plan does NOT have gated capabilities', () => {
    const gatedCaps: Array<Parameters<typeof hasCapability>[1]> = [
      'dailyReports',
      'forecasting',
      'developerPersonalView',
      'nlQuery',
      'pdfExport',
      'scheduledCsvExport',
      'skillProfile',
      'customMetricWeights',
    ];
    for (const cap of gatedCaps) {
      expect(hasCapability('free', cap)).toBe(false);
    }
  });
});

// ---------------------------------------------------------------------------
// 12. trial_used invariant — cannot re-trial after expiry
// ---------------------------------------------------------------------------

describe('trial_used invariant — no re-trial after expiry', () => {
  it('throws TRIAL_ALREADY_USED even after the trial expired and plan is back to free', async () => {
    const { deps, billingRepo } = makeDeps();
    // Post-expiry state: plan=free, status=active, BUT trial_used=true.
    (billingRepo.find as Mock).mockResolvedValue(
      makeFreeRow({ plan: 'free', status: 'active', trial_used: true }),
    );

    await expect(new TrialService(deps).startTrial(WS_ID, USER_ID)).rejects.toMatchObject({
      code: 'TRIAL_ALREADY_USED',
    });

    expect((billingRepo.startTrial as Mock)).not.toHaveBeenCalled();
  });

  it('TRIAL_ALREADY_USED is a 409 error', () => {
    let caught: AppError | null = null;
    try {
      throw new AppError('TRIAL_ALREADY_USED', {});
    } catch (e) {
      caught = e as AppError;
    }
    expect(caught?.status).toBe(409);
    expect(caught?.code).toBe('TRIAL_ALREADY_USED');
  });
});
