/**
 * quiet-hours.test.ts — Tests for quiet-hours logic in NotificationsService.
 *
 * Verifies:
 *   - Non-critical notification during quiet hours is deferred (staged to batched_outbox).
 *   - critical_anomaly bypasses quiet hours and is delivered immediately.
 *   - Notification outside quiet hours is delivered immediately.
 *   - Midnight-wrapping quiet hours (e.g. 22:00–07:00) work correctly.
 *
 * Uses vitest's fake timers to inject a deterministic clock.
 * Rules §14.6 — inject clock; never use new Date() directly in tests.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { NotificationsService } from '../../src/modules/notifications/notifications.service.js';
import type { NotificationPreferenceRow } from '../../src/modules/notifications/notifications.repository.js';
import { NotificationType } from '../../src/modules/notifications/types.js';

/** Build a minimal preference row for quiet-hours testing. */
function makePreference(
  quietHoursStart: string | null,
  quietHoursEnd: string | null,
  frequency: 'immediate' | 'batched' = 'immediate',
): NotificationPreferenceRow {
  return {
    user_id:            'user-1' as any,
    notification_type:  NotificationType.PR_STALE,
    email_enabled:      true,
    in_app_enabled:     true,
    push_enabled:       false,
    frequency,
    quiet_hours_start:  quietHoursStart,
    quiet_hours_end:    quietHoursEnd,
    timezone:           null,
    created_at:         new Date(),
    updated_at:         new Date(),
  };
}

/** Build a minimal NotificationsService with only the deps needed for quiet-hours checks. */
function makeService(): NotificationsService {
  return new NotificationsService({
    notificationsRepo:  {} as any,
    membershipsRepo:    {} as any,
    workspacesRepo:     {} as any,
    consentGuard:       {} as any,
    emailSender:        {} as any,
    auditRepo:          {} as any,
    withTransaction:    vi.fn(),
    redis:              {} as any,
    logger:             { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  });
}

describe('NotificationsService.isWithinQuietHours', () => {
  const service = makeService();

  it('returns false when quiet_hours_start is null', () => {
    const pref = makePreference(null, null);
    expect(service.isWithinQuietHours(pref, 'UTC')).toBe(false);
  });

  it('returns false when start === end (degenerate config)', () => {
    const pref = makePreference('10:00', '10:00');
    expect(service.isWithinQuietHours(pref, 'UTC')).toBe(false);
  });

  it('returns true when current time is within non-midnight-wrapping quiet hours', () => {
    // Quiet hours: 22:00–23:59; current time: 22:30 UTC.
    vi.setSystemTime(new Date('2026-07-03T22:30:00Z'));
    const pref = makePreference('22:00', '23:59');
    expect(service.isWithinQuietHours(pref, 'UTC')).toBe(true);
    vi.useRealTimers();
  });

  it('returns false when current time is outside non-midnight-wrapping quiet hours', () => {
    // Quiet hours: 22:00–23:59; current time: 10:00 UTC.
    vi.setSystemTime(new Date('2026-07-03T10:00:00Z'));
    const pref = makePreference('22:00', '23:59');
    expect(service.isWithinQuietHours(pref, 'UTC')).toBe(false);
    vi.useRealTimers();
  });

  it('returns true when current time is within midnight-wrapping quiet hours (after start)', () => {
    // Quiet hours: 22:00–07:00; current time: 23:00 UTC.
    vi.setSystemTime(new Date('2026-07-03T23:00:00Z'));
    const pref = makePreference('22:00', '07:00');
    expect(service.isWithinQuietHours(pref, 'UTC')).toBe(true);
    vi.useRealTimers();
  });

  it('returns true when current time is within midnight-wrapping quiet hours (before end)', () => {
    // Quiet hours: 22:00–07:00; current time: 03:00 UTC.
    vi.setSystemTime(new Date('2026-07-03T03:00:00Z'));
    const pref = makePreference('22:00', '07:00');
    expect(service.isWithinQuietHours(pref, 'UTC')).toBe(true);
    vi.useRealTimers();
  });

  it('returns false when current time is outside midnight-wrapping quiet hours', () => {
    // Quiet hours: 22:00–07:00; current time: 10:00 UTC.
    vi.setSystemTime(new Date('2026-07-03T10:00:00Z'));
    const pref = makePreference('22:00', '07:00');
    expect(service.isWithinQuietHours(pref, 'UTC')).toBe(false);
    vi.useRealTimers();
  });

  it('applies workspace timezone correctly — same UTC time different TZ result', () => {
    // 10:00 UTC = 15:30 IST. Quiet hours 15:00–16:00 IST.
    vi.setSystemTime(new Date('2026-07-03T10:00:00Z'));
    const pref = makePreference('15:00', '16:00');
    expect(service.isWithinQuietHours(pref, 'Asia/Calcutta')).toBe(true);
    expect(service.isWithinQuietHours(pref, 'UTC')).toBe(false);
    vi.useRealTimers();
  });
});

describe('NotificationsService.enqueue — quiet-hours routing', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('stages a non-critical notification in the batched outbox when within quiet hours', async () => {
    // 22:30 UTC — inside quiet hours 22:00–07:00.
    vi.setSystemTime(new Date('2026-07-03T22:30:00Z'));

    const insertBatched = vi.fn().mockResolvedValue({ id: 'batch-1' });
    const insertDelivered = vi.fn();
    const getPreference = vi.fn().mockResolvedValue({
      user_id:            'user-1',
      notification_type:  NotificationType.PR_STALE,
      email_enabled:      true,
      in_app_enabled:     true,
      push_enabled:       false,
      frequency:          'immediate',
      quiet_hours_start:  '22:00',
      quiet_hours_end:    '07:00',
      timezone:           null,
      created_at:         new Date(),
      updated_at:         new Date(),
    });

    const service = new NotificationsService({
      notificationsRepo: {
        getPreference,
        insertBatched,
        insertDelivered,
        getUnflushedBatched: vi.fn(),
        markBatchedFlushed: vi.fn(),
        getAllPreferences: vi.fn(),
        upsertPreference: vi.fn(),
        upsertPushToken: vi.fn(),
        deletePushToken: vi.fn(),
        listPushTokens: vi.fn(),
        listNotifications: vi.fn(),
        markRead: vi.fn(),
        markAllRead: vi.fn(),
        deleteOldNotifications: vi.fn(),
        listUsersByRoles: vi.fn().mockResolvedValue([
          { userId: 'user-1', email: 'admin@example.com', membershipId: 'mem-1' },
        ]),
      } as any,
      membershipsRepo: {
        listUsersByRoles: vi.fn().mockResolvedValue([
          { userId: 'user-1', email: 'admin@example.com', membershipId: 'mem-1' },
        ]),
      } as any,
      workspacesRepo: {
        findById: vi.fn().mockResolvedValue({ timezone: 'UTC' }),
      } as any,
      consentGuard: {} as any,
      emailSender: { send: vi.fn() } as any,
      auditRepo: {} as any,
      withTransaction: vi.fn(),
      redis: {} as any,
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    });

    await service.enqueue({
      workspaceId:  '3fa85f64-5717-4562-b3fc-2c963f66afa6',
      type:         NotificationType.PR_STALE,
      payload: {
        anomaly_id:   '550e8400-e29b-41d4-a716-446655440000',
        pr_id:        'pr-1',
        pr_title:     'Add billing webhook',
        age_hours:    96,
        repository:   'api',
        workspace_id: '3fa85f64-5717-4562-b3fc-2c963f66afa6',
      },
      audienceHint: 'admins_and_managers',
    });

    // Should be staged (batched), not delivered immediately.
    expect(insertBatched).toHaveBeenCalled();
    expect(insertDelivered).not.toHaveBeenCalled();
  });

  it('delivers critical_anomaly immediately even within quiet hours', async () => {
    // 22:30 UTC — inside quiet hours.
    vi.setSystemTime(new Date('2026-07-03T22:30:00Z'));

    const insertBatched  = vi.fn();
    const insertDelivered = vi.fn().mockResolvedValue({ id: 'notif-1' });
    const emailSend       = vi.fn().mockResolvedValue(undefined);
    const getPreference   = vi.fn().mockResolvedValue({
      user_id:            'user-1',
      notification_type:  NotificationType.CRITICAL_ANOMALY,
      email_enabled:      true,
      in_app_enabled:     true,
      push_enabled:       false,
      frequency:          'immediate',
      quiet_hours_start:  '22:00',
      quiet_hours_end:    '07:00',
      timezone:           null,
      created_at:         new Date(),
      updated_at:         new Date(),
    });

    const service = new NotificationsService({
      notificationsRepo: {
        getPreference,
        insertBatched,
        insertDelivered,
        getUnflushedBatched: vi.fn(),
        markBatchedFlushed: vi.fn(),
        getAllPreferences: vi.fn(),
        upsertPreference: vi.fn(),
        upsertPushToken: vi.fn(),
        deletePushToken: vi.fn(),
        listPushTokens: vi.fn(),
        listNotifications: vi.fn(),
        markRead: vi.fn(),
        markAllRead: vi.fn(),
        deleteOldNotifications: vi.fn(),
        listUsersByRoles: vi.fn().mockResolvedValue([
          { userId: 'user-1', email: 'admin@example.com', membershipId: 'mem-1' },
        ]),
      } as any,
      membershipsRepo: {
        listUsersByRoles: vi.fn().mockResolvedValue([
          { userId: 'user-1', email: 'admin@example.com', membershipId: 'mem-1' },
        ]),
      } as any,
      workspacesRepo: {
        findById: vi.fn().mockResolvedValue({ timezone: 'UTC' }),
      } as any,
      consentGuard: {} as any,
      emailSender: { send: emailSend } as any,
      auditRepo: {} as any,
      withTransaction: vi.fn(),
      redis: {} as any,
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    });

    await service.enqueue({
      workspaceId:    '3fa85f64-5717-4562-b3fc-2c963f66afa6',
      type:           NotificationType.CRITICAL_ANOMALY,
      payload: {
        anomaly_id:    '550e8400-e29b-41d4-a716-446655440000',
        anomaly_type:  'force_push',
        subject_label: 'Priya Shah',
        severity:      'critical',
        workspace_id:  '3fa85f64-5717-4562-b3fc-2c963f66afa6',
      },
      sourceAnomalyId: '550e8400-e29b-41d4-a716-446655440000',
      audienceHint:    'admins_and_managers',
    });

    // Must be delivered immediately — NOT batched.
    expect(insertDelivered).toHaveBeenCalled();
    expect(insertBatched).not.toHaveBeenCalled();
    // Email must be sent.
    expect(emailSend).toHaveBeenCalled();
  });
});

describe('NotificationsService.enqueue — warning_anomaly bundling', () => {
  it('does NOT insert a standalone notification row for warning_anomaly by default', async () => {
    const insertDelivered = vi.fn();
    const insertBatched   = vi.fn();
    const getPreference   = vi.fn().mockResolvedValue(null); // use defaults

    const service = new NotificationsService({
      notificationsRepo: {
        getPreference,
        insertBatched,
        insertDelivered,
        getUnflushedBatched: vi.fn(),
        markBatchedFlushed: vi.fn(),
        getAllPreferences: vi.fn(),
        upsertPreference: vi.fn(),
        upsertPushToken: vi.fn(),
        deletePushToken: vi.fn(),
        listPushTokens: vi.fn(),
        listNotifications: vi.fn(),
        markRead: vi.fn(),
        markAllRead: vi.fn(),
        deleteOldNotifications: vi.fn(),
        listUsersByRoles: vi.fn().mockResolvedValue([
          { userId: 'user-1', email: 'admin@example.com', membershipId: 'mem-1' },
        ]),
      } as any,
      membershipsRepo: {
        listUsersByRoles: vi.fn().mockResolvedValue([
          { userId: 'user-1', email: 'admin@example.com', membershipId: 'mem-1' },
        ]),
      } as any,
      workspacesRepo: {
        findById: vi.fn().mockResolvedValue({ timezone: 'UTC' }),
      } as any,
      consentGuard: {} as any,
      emailSender: { send: vi.fn() } as any,
      auditRepo: {} as any,
      withTransaction: vi.fn(),
      redis: {} as any,
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    });

    await service.enqueue({
      workspaceId:   '3fa85f64-5717-4562-b3fc-2c963f66afa6',
      type:          NotificationType.WARNING_ANOMALY,
      payload: {
        anomaly_id:    '550e8400-e29b-41d4-a716-446655440000',
        anomaly_type:  'large_diff',
        subject_label: 'a team member',
        severity:      'warning',
        workspace_id:  '3fa85f64-5717-4562-b3fc-2c963f66afa6',
      },
      sourceAnomalyId: '550e8400-e29b-41d4-a716-446655440000',
      audienceHint:    'admins_and_managers',
    });

    // warning_anomaly is bundled_in_report_by_default=true.
    // With default frequency='immediate' no explicit override was set (null pref),
    // the DEFAULT_NOTIFICATION_PREFERENCE gives frequency='immediate' but the
    // bundling gate skips delivery when bundled_in_report_by_default=true AND
    // pref.frequency !== 'immediate' override is absent.
    // Both insertDelivered and insertBatched should be NO-OPs.
    expect(insertDelivered).not.toHaveBeenCalled();
    expect(insertBatched).not.toHaveBeenCalled();
  });
});

describe('NotificationsService.enqueue — new_ai_insight consent gate', () => {
  it('does NOT deliver new_ai_insight to a manager when individual consent is not granted', async () => {
    const insertDelivered = vi.fn();
    const getPreference   = vi.fn().mockResolvedValue(null);

    // ConsentGuard throws CONSENT_NOT_GRANTED for the non-consented developer.
    const consentGuard = {
      assertCanView: vi.fn().mockImplementation(() => {
        throw Object.assign(new Error('CONSENT_NOT_GRANTED'), { code: 'CONSENT_NOT_GRANTED' });
      }),
    };

    const service = new NotificationsService({
      notificationsRepo: {
        getPreference,
        insertDelivered,
        insertBatched:       vi.fn(),
        getUnflushedBatched: vi.fn(),
        markBatchedFlushed:  vi.fn(),
        getAllPreferences:    vi.fn(),
        upsertPreference:    vi.fn(),
        upsertPushToken:     vi.fn(),
        deletePushToken:     vi.fn(),
        listPushTokens:      vi.fn(),
        listNotifications:   vi.fn(),
        markRead:            vi.fn(),
        markAllRead:         vi.fn(),
        deleteOldNotifications: vi.fn(),
        findUserByMembership: vi.fn()
          .mockImplementation((id: string) => {
            if (id === 'mem-developer') return { userId: 'user-dev', email: 'dev@example.com', membershipId: 'mem-developer' };
            return null;
          }),
        listUsersByRoles: vi.fn().mockResolvedValue([
          { userId: 'user-manager', email: 'mgr@example.com', membershipId: 'mem-manager' },
        ]),
      } as any,
      membershipsRepo: {
        // Developer
        findUserByMembership: vi.fn()
          .mockImplementation((id: string) => {
            if (id === 'mem-developer') return { userId: 'user-dev', email: 'dev@example.com', membershipId: 'mem-developer' };
            return null;
          }),
        listUsersByRoles: vi.fn().mockResolvedValue([
          { userId: 'user-manager', email: 'mgr@example.com', membershipId: 'mem-manager' },
        ]),
      } as any,
      workspacesRepo: {
        findById: vi.fn().mockResolvedValue({ timezone: 'UTC' }),
      } as any,
      consentGuard: consentGuard as any,
      emailSender: { send: vi.fn() } as any,
      auditRepo: {} as any,
      withTransaction: vi.fn(),
      redis: {} as any,
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    });

    await service.enqueue({
      workspaceId:      '3fa85f64-5717-4562-b3fc-2c963f66afa6',
      type:             NotificationType.NEW_AI_INSIGHT,
      payload: {
        insight_id:   '9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d',
        insight_type: 'pattern',
        summary:      'You committed late at night 3 days this week. Consider adjusting your schedule.',
        insight_tag:  'flag',
        workspace_id: '3fa85f64-5717-4562-b3fc-2c963f66afa6',
      },
      audienceHint:      'developer_and_manager',
      audienceSubjectId: 'mem-developer',
      managerConsentScope: 'metrics',
    });

    // Developer self should receive it.
    // Manager should NOT receive it because consent guard threw.
    // Only 1 delivery call — the developer.
    const calls = (insertDelivered as ReturnType<typeof vi.fn>).mock.calls;
    const recipientUserIds = calls.map((c: any[]) => c[0]?.userId).filter(Boolean);
    expect(recipientUserIds).not.toContain('user-manager');
    expect(recipientUserIds).toContain('user-dev');
  });
});
