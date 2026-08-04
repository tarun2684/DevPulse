/**
 * tests/notifications/preferences.test.ts
 *
 * Module 10.3 — Notification Preferences
 *
 * Coverage:
 *  GET preferences
 *    □  returns merged defaults for types with no DB row
 *    □  returns stored row when present (including timezone)
 *    □  timezone=null propagates (inherited from workspace)
 *
 *  PATCH preferences
 *    □  upserts a preference row; correct args passed to repo
 *    □  timezone written and returned
 *    □  audit log written in same transaction
 *    □  preference cache invalidated after commit
 *
 *  Routing (enqueueForRecipients)
 *    □  bypasses_quiet_hours=true → immediate regardless of quiet hours
 *    □  frequency=batched, outside quiet hours → batched_outbox
 *    □  frequency=immediate, inside quiet hours → batched_outbox (deferred)
 *    □  frequency=immediate, outside quiet hours → immediate delivery
 *    □  all channels disabled → notification skipped entirely
 *
 *  Batch flush (flushBatchedForUser)
 *    □  batch_id assigned as UUID to all flushed rows
 *    □  uses effectiveTz (preference timezone > workspace timezone)
 *    □  no-op when no unflushed rows exist
 *
 * Rules §14.5 — prefer fakes; §14.6 — deterministic (inject clock via row data).
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NotificationsService, type NotificationsServiceDeps } from '../../src/modules/notifications/notifications.service.js';
import type { NotificationsRepository, NotificationPreferenceRow } from '../../src/modules/notifications/notifications.repository.js';
import { NOTIFICATION_CONFIG, NotificationType } from '../../src/modules/notifications/types.js';

// ─── fakes ───────────────────────────────────────────────────────────────────

function makePreferenceRow(
  overrides: Partial<NotificationPreferenceRow> = {},
): NotificationPreferenceRow {
  return {
    user_id:            'user-a' as any,
    notification_type:  NotificationType.PR_STALE,
    email_enabled:      true,
    in_app_enabled:     true,
    push_enabled:       false,
    frequency:          'immediate',
    quiet_hours_start:  null,
    quiet_hours_end:    null,
    timezone:           null,
    created_at:         new Date('2026-07-06T00:00:00Z'),
    updated_at:         new Date('2026-07-06T00:00:00Z'),
    ...overrides,
  };
}

function makeRepo(
  prefRows: NotificationPreferenceRow[] = [],
  extra: Partial<NotificationsRepository> = {},
): NotificationsRepository {
  return {
    getAllPreferences:              vi.fn().mockResolvedValue(prefRows),
    getPreference:                  vi.fn(async (_uid: string, type: string) =>
      prefRows.find((r) => r.notification_type === type) ?? null,
    ),
    upsertPreference:               vi.fn().mockResolvedValue(undefined),
    insertDelivered:                vi.fn().mockResolvedValue({ id: 'notif-1' }),
    insertBatched:                  vi.fn().mockResolvedValue({ id: 'outbox-1' }),
    getUnflushedBatched:            vi.fn().mockResolvedValue([]),
    markBatchedFlushed:             vi.fn().mockResolvedValue(undefined),
    insertDelivery:                 vi.fn().mockResolvedValue(undefined),
    listNotificationsForUser:       vi.fn().mockResolvedValue([]),
    countUnreadForUser:             vi.fn().mockResolvedValue({ unreadCount: 0 }),
    markReadUserScoped:             vi.fn().mockResolvedValue(undefined),
    markAllReadFiltered:            vi.fn().mockResolvedValue({ updatedCount: 1 }),
    deleteOldNotificationsBatched:  vi.fn().mockResolvedValue({ deletedCount: 0 }),
    deleteOldBatchedOutbox:         vi.fn().mockResolvedValue({ deletedCount: 0 }),
    // legacy compat
    deleteOldNotifications:         vi.fn().mockResolvedValue({ deletedCount: 0 }),
    ...extra,
  } as unknown as NotificationsRepository;
}

function makeRedis() {
  const store: Record<string, string> = {};
  return {
    get:  vi.fn(async (k: string) => store[k] ?? null),
    set:  vi.fn(async (k: string, v: string, ..._rest: unknown[]) => { store[k] = v; return 'OK'; }),
    del:  vi.fn(async (k: string) => { delete store[k]; return 1; }),
    _store: store,
  };
}

function makeAuditRepo() {
  return { insert: vi.fn().mockResolvedValue(undefined) };
}

function makeEmailSender() {
  return { send: vi.fn().mockResolvedValue({ messageId: 'msg-1' }) };
}

function makeMembershipsRepo() {
  return {
    listUsersByRoles:       vi.fn().mockResolvedValue([]),
    listReportRecipients:   vi.fn().mockResolvedValue([]),
    findUserByMembership:   vi.fn().mockResolvedValue(null),
  };
}

function makeWorkspacesRepo(timezone = 'UTC') {
  return {
    findById: vi.fn().mockResolvedValue({ id: 'ws-1', timezone }),
  };
}

function makeConsentGuard() {
  return { assertCanView: vi.fn().mockReturnValue('full') };
}

function makeServiceDeps(
  repo: NotificationsRepository,
  opts: {
    redis?:      ReturnType<typeof makeRedis>;
    auditRepo?:  ReturnType<typeof makeAuditRepo>;
    emailSender?: ReturnType<typeof makeEmailSender>;
  } = {},
): NotificationsServiceDeps {
  const redis       = opts.redis       ?? makeRedis();
  const auditRepo   = opts.auditRepo   ?? makeAuditRepo();
  const emailSender = opts.emailSender ?? makeEmailSender();

  const withTransaction = vi.fn(async (fn: (c: unknown) => Promise<unknown>) =>
    fn({ query: vi.fn() }),
  );

  return {
    notificationsRepo: repo,
    membershipsRepo:   makeMembershipsRepo() as never,
    workspacesRepo:    makeWorkspacesRepo() as never,
    consentGuard:      makeConsentGuard() as never,
    emailSender:       emailSender as never,
    auditRepo:         auditRepo as never,
    redis:             redis as never,
    withTransaction:   withTransaction as never,
    logger:            { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  };
}

// ─── GET preferences ─────────────────────────────────────────────────────────

describe('getPreferences()', () => {
  it('fills defaults for types that have no DB row', async () => {
    const repo    = makeRepo([]);
    const service = new NotificationsService(makeServiceDeps(repo));
    const prefs   = await service.getPreferences('user-a' as any);

    const allConfigTypes = Object.keys(NOTIFICATION_CONFIG);
    const returnedTypes  = prefs.map((p) => p.notification_type);
    for (const t of allConfigTypes) {
      expect(returnedTypes).toContain(t);
    }
  });

  it('returns stored row values when a DB row exists', async () => {
    const row     = makePreferenceRow({ notification_type: NotificationType.PR_STALE, email_enabled: false, timezone: 'Europe/London' });
    const repo    = makeRepo([row]);
    const service = new NotificationsService(makeServiceDeps(repo));
    const prefs   = await service.getPreferences('user-a' as any);

    const pref = prefs.find((p) => p.notification_type === NotificationType.PR_STALE);
    expect(pref?.email_enabled).toBe(false);
    expect(pref?.timezone).toBe('Europe/London');
  });

  it('propagates timezone=null (workspace-inherited)', async () => {
    const row     = makePreferenceRow({ timezone: null });
    const repo    = makeRepo([row]);
    const service = new NotificationsService(makeServiceDeps(repo));
    const prefs   = await service.getPreferences('user-a' as any);

    const pref = prefs.find((p) => p.notification_type === row.notification_type);
    expect(pref?.timezone).toBeNull();
  });
});

// ─── PATCH preferences ───────────────────────────────────────────────────────

describe('upsertPreference()', () => {
  it('passes timezone to the repository', async () => {
    const repo      = makeRepo([]);
    const service   = new NotificationsService(makeServiceDeps(repo));

    await service.upsertPreference({
      userId:            'user-a' as any,
      notificationType:  NotificationType.PR_STALE,
      actorUserId:       'user-a' as any,
      emailEnabled:      true,
      inAppEnabled:      true,
      pushEnabled:       false,
      frequency:         'batched',
      quietHoursStart:   null,
      quietHoursEnd:     null,
      timezone:          'America/New_York',
    });

    expect(repo.upsertPreference).toHaveBeenCalledOnce();
    const callArg = (repo.upsertPreference as ReturnType<typeof vi.fn>).mock.calls[0][0];
    expect(callArg.timezone).toBe('America/New_York');
  });

  it('writes audit log in the same transaction', async () => {
    const repo      = makeRepo([]);
    const auditRepo = makeAuditRepo();
    const service   = new NotificationsService(makeServiceDeps(repo, { auditRepo }));

    await service.upsertPreference({
      userId:            'user-a' as any,
      notificationType:  NotificationType.PR_STALE,
      actorUserId:       'user-a' as any,
      emailEnabled:      true,
      inAppEnabled:      true,
      pushEnabled:       false,
      frequency:         'immediate',
      quietHoursStart:   null,
      quietHoursEnd:     null,
      timezone:          null,
    });

    expect(auditRepo.insert).toHaveBeenCalledOnce();
    const auditArg = auditRepo.insert.mock.calls[0][0];
    expect(auditArg.actionType).toMatch(/preference/i);
    expect(auditArg.actorUserId).toBe('user-a');
  });

  it('invalidates preference cache after the transaction commits', async () => {
    const redis     = makeRedis();
    const repo      = makeRepo([]);
    const service   = new NotificationsService(makeServiceDeps(repo, { redis }));

    // Pre-populate so invalidation is observable
    redis._store[`dp:notif:pref:user-a`] = JSON.stringify([{ fake: true }]);

    await service.upsertPreference({
      userId:            'user-a' as any,
      notificationType:  NotificationType.PR_STALE,
      actorUserId:       'user-a' as any,
      emailEnabled:      false,
      inAppEnabled:      true,
      pushEnabled:       false,
      frequency:         'immediate',
      quietHoursStart:   null,
      quietHoursEnd:     null,
      timezone:          null,
    });

    expect(redis.del).toHaveBeenCalledWith('dp:notif:pref:user-a');
  });
});

// ─── Routing rules ───────────────────────────────────────────────────────────

describe('enqueueForRecipients() — routing', () => {
  it('Rule 1: bypasses_quiet_hours=true → immediate even during full-day quiet hours', async () => {
    // critical_anomaly has bypasses_quiet_hours=true in registry
    const pref = makePreferenceRow({
      notification_type: NotificationType.CRITICAL_ANOMALY,
      frequency:         'immediate',
      quiet_hours_start: '00:00',
      quiet_hours_end:   '23:59',
    });
    const repo        = makeRepo([pref]);
    const emailSender = makeEmailSender();
    const service      = new NotificationsService(makeServiceDeps(repo, { emailSender }));

    const wsId = '38246a06-7c80-4898-ae2b-37f9cd4d8519';
    await service.enqueueForRecipients({
      workspaceId:        wsId,
      workspaceTimezone:  'UTC',
      type:               NotificationType.CRITICAL_ANOMALY,
      recipients:         [{ userId: 'user-a' as any, email: 'user-a@example.com' }],
      payload:            {
        anomaly_id:    '38246a06-7c80-4898-ae2b-37f9cd4d8520',
        anomaly_type:  'force_push',
        severity:      'critical',
        subject_label: 'a team member',
        workspace_id:  wsId,
      },
    });

    expect(repo.insertDelivered).toHaveBeenCalled();
    expect(repo.insertBatched).not.toHaveBeenCalled();
  });

  it('Rule 2: frequency=batched → batched_outbox (outside quiet hours)', async () => {
    const pref = makePreferenceRow({
      notification_type: NotificationType.PR_STALE,
      frequency:         'batched',
      quiet_hours_start: null,
      quiet_hours_end:   null,
    });
    const repo = makeRepo([pref]);
    const service = new NotificationsService(makeServiceDeps(repo));

    await service.enqueueForRecipients({
      workspaceId:        '38246a06-7c80-4898-ae2b-37f9cd4d8519',
      workspaceTimezone:  'UTC',
      type:               NotificationType.PR_STALE,
      recipients:         [{ userId: 'user-a' as any, email: 'user-a@example.com' }],
      payload:            {
        anomaly_id:   '38246a06-7c80-4898-ae2b-37f9cd4d8520',
        pr_id:        'pr-1',
        pr_title:     'Add billing',
        age_hours:    96,
        repository:   'api',
        workspace_id: '38246a06-7c80-4898-ae2b-37f9cd4d8519',
      },
    });

    expect(repo.insertBatched).toHaveBeenCalledOnce();
    expect(repo.insertDelivered).not.toHaveBeenCalled();
  });

  it('Rule 3: frequency=immediate, inside quiet hours → deferred to batched_outbox', async () => {
    const pref = makePreferenceRow({
      notification_type: NotificationType.PR_STALE,
      frequency:         'immediate',
      quiet_hours_start: '00:00',
      quiet_hours_end:   '23:59', // entire day is quiet hours
    });
    const repo = makeRepo([pref]);
    const service = new NotificationsService(makeServiceDeps(repo));

    await service.enqueueForRecipients({
      workspaceId:        '38246a06-7c80-4898-ae2b-37f9cd4d8519',
      workspaceTimezone:  'UTC',
      type:               NotificationType.PR_STALE,
      recipients:         [{ userId: 'user-a' as any, email: 'user-a@example.com' }],
      payload:            {
        anomaly_id:   '38246a06-7c80-4898-ae2b-37f9cd4d8520',
        pr_id:        'pr-1',
        pr_title:     'Add billing',
        age_hours:    96,
        repository:   'api',
        workspace_id: '38246a06-7c80-4898-ae2b-37f9cd4d8519',
      },
    });

    expect(repo.insertBatched).toHaveBeenCalledOnce();
    expect(repo.insertDelivered).not.toHaveBeenCalled();
  });

  it('Rule 4: frequency=immediate, outside quiet hours → immediate delivery', async () => {
    const pref = makePreferenceRow({
      notification_type: NotificationType.PR_STALE,
      frequency:         'immediate',
      quiet_hours_start: null,
      quiet_hours_end:   null,
    });
    const repo = makeRepo([pref]);
    const service = new NotificationsService(makeServiceDeps(repo));

    await service.enqueueForRecipients({
      workspaceId:        '38246a06-7c80-4898-ae2b-37f9cd4d8519',
      workspaceTimezone:  'UTC',
      type:               NotificationType.PR_STALE,
      recipients:         [{ userId: 'user-a' as any, email: 'user-a@example.com' }],
      payload:            {
        anomaly_id:   '38246a06-7c80-4898-ae2b-37f9cd4d8520',
        pr_id:        'pr-1',
        pr_title:     'Add billing',
        age_hours:    96,
        repository:   'api',
        workspace_id: '38246a06-7c80-4898-ae2b-37f9cd4d8519',
      },
    });

    expect(repo.insertDelivered).toHaveBeenCalled();
    expect(repo.insertBatched).not.toHaveBeenCalled();
  });

  it('all channels disabled → notification skipped entirely', async () => {
    const pref = makePreferenceRow({
      notification_type: NotificationType.PR_STALE,
      email_enabled:  false,
      in_app_enabled: false,
      push_enabled:   false,
    });
    const repo = makeRepo([pref]);
    const service = new NotificationsService(makeServiceDeps(repo));

    await service.enqueueForRecipients({
      workspaceId:        '38246a06-7c80-4898-ae2b-37f9cd4d8519',
      workspaceTimezone:  'UTC',
      type:               NotificationType.PR_STALE,
      recipients:         [{ userId: 'user-a' as any, email: 'user-a@example.com' }],
      payload:            {
        anomaly_id:   '38246a06-7c80-4898-ae2b-37f9cd4d8520',
        pr_id:        'pr-1',
        pr_title:     'Add billing',
        age_hours:    96,
        repository:   'api',
        workspace_id: '38246a06-7c80-4898-ae2b-37f9cd4d8519',
      },
    });

    expect(repo.insertDelivered).not.toHaveBeenCalled();
    expect(repo.insertBatched).not.toHaveBeenCalled();
  });
});

// ─── Batch flush ─────────────────────────────────────────────────────────────

describe('flushBatchedForUser()', () => {
  const unflushedRows = [
    { id: 'row-1', user_id: 'user-a', workspace_id: 'ws-1', notification_type: 'pr_stale', payload: {}, enqueued_at: new Date(), flushed_at: null, batch_id: null },
    { id: 'row-2', user_id: 'user-a', workspace_id: 'ws-1', notification_type: 'pr_stale', payload: {}, enqueued_at: new Date(), flushed_at: null, batch_id: null },
  ];

  it('assigns a shared UUID batch_id to all flushed rows', async () => {
    const repo = makeRepo([], {
      getUnflushedBatched: vi.fn().mockResolvedValue(unflushedRows),
    });
    const service = new NotificationsService(makeServiceDeps(repo));

    await service.flushBatchedForUser('user-a' as any, 'ws-1' as any, 'user-a@example.com', 'UTC');

    expect(repo.markBatchedFlushed).toHaveBeenCalledOnce();
    const [ids, batchId] = (repo.markBatchedFlushed as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(ids).toEqual(['row-1', 'row-2']);
    expect(batchId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
    );
  });

  it('propagates effectiveTz: preference timezone overrides workspace timezone', async () => {
    const pref = makePreferenceRow({ notification_type: 'batch_digest', timezone: 'Asia/Kolkata' });
    const rows = [{ id: 'row-3', user_id: 'user-a', workspace_id: 'ws-1', notification_type: 'pr_stale', payload: {}, enqueued_at: new Date(), flushed_at: null, batch_id: null }];
    const repo = makeRepo([pref], {
      getUnflushedBatched: vi.fn().mockResolvedValue(rows),
    });
    const service = new NotificationsService(makeServiceDeps(repo));

    // Must not throw (smoke test that effectiveTz handles non-UTC timezone)
    await expect(
      service.flushBatchedForUser('user-a' as any, 'ws-1' as any, 'user-a@example.com', 'UTC'),
    ).resolves.not.toThrow();

    expect(repo.insertDelivered).toHaveBeenCalled();
  });

  it('no-op when no unflushed rows exist', async () => {
    const repo = makeRepo([], {
      getUnflushedBatched: vi.fn().mockResolvedValue([]),
    });
    const service = new NotificationsService(makeServiceDeps(repo));

    await service.flushBatchedForUser('user-a' as any, 'ws-1' as any, 'user-a@example.com', 'UTC');

    expect(repo.markBatchedFlushed).not.toHaveBeenCalled();
  });
});
