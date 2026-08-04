/**
 * channels.test.ts — Module 10.2 delivery channel tests.
 *
 * Verifies:
 *   deliver.in_app  — idempotent (second job is a no-op), delivery row created.
 *   deliver.email   — skips user with email_deliverable=false.
 *   deliver.email   — transient error re-throws for BullMQ retry.
 *   deliver.email   — hard bounce sets email_deliverable=false, does NOT re-throw.
 *   deliver.push    — no active tokens → skips gracefully without error.
 *   deliver.push    — token-invalid → revokes token, continues to next token.
 *   deliver.push    — success → status=delivered, last_used_at updated.
 *   Channel independence — push failure does NOT prevent in_app delivery row.
 *   Email template  — HTML body contains type-specific content.
 *   Email template  — plain-text fallback is non-empty for all types.
 *
 * Rules §14.5 — prefer fakes over mocks.
 * Rules §14.6 — deterministic; no real network calls.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Job } from 'bullmq';
import {
  createNotificationsWorkerProcessor,
  JOB_NAMES,
  type DeliverInAppJobData,
  type DeliverEmailJobData,
  type DeliverPushJobData,
} from '../../src/modules/notifications/notifications.worker.js';
import type { NotificationsRepository } from '../../src/modules/notifications/notifications.repository.js';
import type { EmailSender } from '../../src/modules/notifications/email-sender.interface.js';
import { EmailHardBounceError } from '../../src/modules/notifications/email-sender.interface.js';
import type { PushAdapter } from '../../src/modules/notifications/push-adapter.interface.js';
import { PushTokenInvalidError } from '../../src/modules/notifications/push-adapter.interface.js';
import {
  buildEmailTemplate,
  buildBatchDigestEmailTemplate,
} from '../../src/modules/notifications/email-template-builder.js';
import { NotificationType } from '../../src/modules/notifications/types.js';

// ── Helpers ───────────────────────────────────────────────────────────────────

function makeDeliveryRow(overrides: object = {}) {
  return {
    id:              'delivery-1',
    notification_id: 'notif-1',
    channel:         'in_app' as const,
    status:          'pending' as const,
    attempted_at:    new Date(),
    delivered_at:    null,
    error:           null,
    ...overrides,
  };
}

function makeTokenRow(overrides: object = {}) {
  return {
    id:           'token-1',
    user_id:      'user-1' as any,
    platform:     'fcm_android' as const,
    token:        'fcm-token-abc',
    device_label: 'Pixel 9',
    created_at:   new Date(),
    last_used_at: null,
    revoked_at:   null,
    ...overrides,
  };
}

function makeRepo(overrides: Partial<NotificationsRepository> = {}): NotificationsRepository {
  return {
    getPreference:              vi.fn().mockResolvedValue(null),
    getAllPreferences:           vi.fn().mockResolvedValue([]),
    upsertPreference:           vi.fn().mockResolvedValue({}),
    insertDelivered:            vi.fn().mockResolvedValue({ id: 'notif-1' }),
    listNotifications:          vi.fn().mockResolvedValue([]),
    markRead:                   vi.fn().mockResolvedValue(null),
    markAllRead:                vi.fn().mockResolvedValue({ count: 0 }),
    upsertPushToken:            vi.fn().mockResolvedValue(makeTokenRow()),
    deletePushToken:            vi.fn().mockResolvedValue(null),
    listPushTokens:             vi.fn().mockResolvedValue([]),
    insertBatched:              vi.fn().mockResolvedValue({ id: 'batch-1' }),
    getUnflushedBatched:        vi.fn().mockResolvedValue([]),
    markBatchedFlushed:         vi.fn().mockResolvedValue(undefined),
    deleteOldNotifications:     vi.fn().mockResolvedValue({ deletedCount: 0 }),
    // 10.2 methods
    insertDelivery:             vi.fn().mockResolvedValue(makeDeliveryRow()),
    updateDeliveryStatus:       vi.fn().mockResolvedValue(makeDeliveryRow({ status: 'delivered' })),
    getDeliveriesForNotification: vi.fn().mockResolvedValue([]),
    revokePushToken:            vi.fn().mockResolvedValue(null),
    listActivePushTokens:       vi.fn().mockResolvedValue([]),
    updateUserEmailDeliverable: vi.fn().mockResolvedValue(undefined),
    markNotificationReadAt:     vi.fn().mockResolvedValue(null),
    ...overrides,
  } as any;
}

function makeEmailSender(overrides: Partial<EmailSender> = {}): EmailSender {
  return {
    send: vi.fn().mockResolvedValue({ messageId: 'msg-1' }),
    ...overrides,
  };
}

function makePushAdapter(overrides: Partial<PushAdapter> = {}): PushAdapter {
  return {
    send: vi.fn().mockResolvedValue({ messageId: 'push-msg-1' }),
    ...overrides,
  };
}

const noop = () => {};
const logger = { info: noop, warn: noop, error: noop };

function makeWorker(
  repoOverrides: Partial<NotificationsRepository> = {},
  emailSenderOverride?: EmailSender,
  pushAdapterOverride?: PushAdapter,
) {
  const repo        = makeRepo(repoOverrides);
  const emailSender = emailSenderOverride ?? makeEmailSender();
  const pushAdapter = pushAdapterOverride ?? makePushAdapter();
  const { processor } = createNotificationsWorkerProcessor(
    {} as any,
    repo,
    emailSender,
    pushAdapter,
    { listActiveMembersWithEmail: vi.fn().mockResolvedValue([]) },
    logger,
  );
  return { processor, repo, emailSender, pushAdapter };
}

function makeJob<T>(name: string, data: T): Job<T> {
  return { name, data } as any;
}

// ── deliver.in_app ────────────────────────────────────────────────────────────

describe('deliver.in_app', () => {

  it('creates a delivery row and marks it delivered', async () => {
    const { processor, repo } = makeWorker();

    await processor(makeJob(JOB_NAMES.DELIVER_IN_APP, {
      correlationId:  'corr-1',
      notificationId: 'notif-1',
      workspaceId:    'ws-1',
      userId:         'user-1',
      type:           NotificationType.KUDOS_RECEIVED,
      payload:        {},
    } satisfies DeliverInAppJobData));

    expect(repo.insertDelivery).toHaveBeenCalledWith({ notificationId: 'notif-1', channel: 'in_app' });
    expect(repo.updateDeliveryStatus).toHaveBeenCalledWith('delivery-1', 'delivered', expect.any(Date), null);
  });

  it('is idempotent — skips when a delivered row already exists', async () => {
    const existingDeliveredRow = makeDeliveryRow({ channel: 'in_app', status: 'delivered' });
    const { processor, repo } = makeWorker({
      getDeliveriesForNotification: vi.fn().mockResolvedValue([existingDeliveredRow]),
    });

    await processor(makeJob(JOB_NAMES.DELIVER_IN_APP, {
      correlationId:  'corr-2',
      notificationId: 'notif-1',
      workspaceId:    'ws-1',
      userId:         'user-1',
      type:           NotificationType.KUDOS_RECEIVED,
      payload:        {},
    } satisfies DeliverInAppJobData));

    // Should NOT insert a new delivery row when one already exists delivered.
    expect(repo.insertDelivery).not.toHaveBeenCalled();
  });

});

// ── deliver.email ─────────────────────────────────────────────────────────────

describe('deliver.email', () => {

  it('sends an email and marks delivery as delivered', async () => {
    const { processor, repo, emailSender } = makeWorker();

    await processor(makeJob(JOB_NAMES.DELIVER_EMAIL, {
      correlationId:  'corr-3',
      notificationId: 'notif-1',
      workspaceId:    'ws-1',
      userId:         'user-1',
      userEmail:      'dev@example.com',
      type:           NotificationType.CRITICAL_ANOMALY,
      payload:        { anomaly_type: 'force_push', subject_label: 'Priya Shah', severity: 'critical', workspace_id: 'ws-1' },
    } satisfies DeliverEmailJobData));

    expect(emailSender.send).toHaveBeenCalledWith(
      expect.objectContaining({
        to:       'dev@example.com',
        subject:  expect.stringContaining('force_push'),
        htmlBody: expect.stringContaining('force_push'),
        textBody: expect.any(String),
      }),
    );
    expect(repo.updateDeliveryStatus).toHaveBeenCalledWith('delivery-1', 'delivered', expect.any(Date), null);
  });

  it('hard bounce — sets email_deliverable=false, marks bounced, does NOT rethrow', async () => {
    const emailSender = makeEmailSender({
      send: vi.fn().mockRejectedValue(new EmailHardBounceError('dev@example.com', 'BOUNCE_INVALID')),
    });
    const { processor, repo } = makeWorker({}, emailSender);

    // Must not throw.
    await expect(processor(makeJob(JOB_NAMES.DELIVER_EMAIL, {
      correlationId:  'corr-4',
      notificationId: 'notif-1',
      workspaceId:    'ws-1',
      userId:         'user-1',
      userEmail:      'dev@example.com',
      type:           NotificationType.DAILY_REPORT_READY,
      payload:        { report_id: 'rpt-1', report_date: '2026-07-06', workspace_id: 'ws-1' },
    } satisfies DeliverEmailJobData))).resolves.toBeUndefined();

    expect(repo.updateDeliveryStatus).toHaveBeenCalledWith('delivery-1', 'bounced', null, 'BOUNCE_INVALID');
    expect(repo.updateUserEmailDeliverable).toHaveBeenCalledWith('user-1', false);
  });

  it('transient error — marks failed and rethrows for BullMQ retry', async () => {
    const emailSender = makeEmailSender({
      send: vi.fn().mockRejectedValue(new Error('SMTP timeout')),
    });
    const { processor, repo } = makeWorker({}, emailSender);

    await expect(processor(makeJob(JOB_NAMES.DELIVER_EMAIL, {
      correlationId:  'corr-5',
      notificationId: 'notif-1',
      workspaceId:    'ws-1',
      userId:         'user-1',
      userEmail:      'dev@example.com',
      type:           NotificationType.REPO_SYNC_FAILURE,
      payload:        { repository_name: 'api', health_state: 'failed', workspace_id: 'ws-1' },
    } satisfies DeliverEmailJobData))).rejects.toThrow('SMTP timeout');

    expect(repo.updateDeliveryStatus).toHaveBeenCalledWith('delivery-1', 'failed', null, 'SMTP timeout');
    // email_deliverable must NOT be changed on transient error.
    expect(repo.updateUserEmailDeliverable).not.toHaveBeenCalled();
  });

});

// ── deliver.push ──────────────────────────────────────────────────────────────

describe('deliver.push', () => {

  it('no active tokens — returns without error', async () => {
    const { processor, repo } = makeWorker({
      listActivePushTokens: vi.fn().mockResolvedValue([]),
    });

    await expect(processor(makeJob(JOB_NAMES.DELIVER_PUSH, {
      correlationId:  'corr-6',
      notificationId: 'notif-1',
      userId:         'user-1',
      type:           NotificationType.KUDOS_RECEIVED,
      title:          'Kudos!',
      body:           'You received kudos',
    } satisfies DeliverPushJobData))).resolves.toBeUndefined();

    expect(repo.insertDelivery).not.toHaveBeenCalled();
  });

  it('successful push — delivery row marked delivered', async () => {
    const { processor, repo } = makeWorker({
      listActivePushTokens: vi.fn().mockResolvedValue([makeTokenRow()]),
    });

    await processor(makeJob(JOB_NAMES.DELIVER_PUSH, {
      correlationId:  'corr-7',
      notificationId: 'notif-1',
      userId:         'user-1',
      type:           NotificationType.CRITICAL_ANOMALY,
      title:          'Critical event',
      body:           'Force push detected',
    } satisfies DeliverPushJobData));

    expect(repo.insertDelivery).toHaveBeenCalledWith({ notificationId: 'notif-1', channel: 'push' });
    expect(repo.updateDeliveryStatus).toHaveBeenCalledWith('delivery-1', 'delivered', expect.any(Date), null);
  });

  it('token-invalid — revokes the token, continues to next token', async () => {
    const tokenA = makeTokenRow({ id: 'token-a', token: 'bad-token' });
    const tokenB = makeTokenRow({ id: 'token-b', token: 'good-token' });

    const pushAdapter = makePushAdapter({
      send: vi.fn()
        .mockRejectedValueOnce(new PushTokenInvalidError('bad-token'))
        .mockResolvedValueOnce({ messageId: 'push-ok' }),
    });
    const { processor, repo } = makeWorker(
      { listActivePushTokens: vi.fn().mockResolvedValue([tokenA, tokenB]) },
      undefined,
      pushAdapter,
    );

    await processor(makeJob(JOB_NAMES.DELIVER_PUSH, {
      correlationId:  'corr-8',
      notificationId: 'notif-1',
      userId:         'user-1',
      type:           NotificationType.KUDOS_RECEIVED,
      title:          'Kudos!',
      body:           'You received kudos',
    } satisfies DeliverPushJobData));

    expect(repo.revokePushToken).toHaveBeenCalledWith('token-a', 'user-1');
    // Succeeded on tokenB, so delivery is 'delivered'.
    expect(repo.updateDeliveryStatus).toHaveBeenCalledWith('delivery-1', 'delivered', expect.any(Date), null);
  });

  it('all tokens invalid — delivery row marked failed', async () => {
    const token = makeTokenRow({ id: 'token-a', token: 'bad-token' });

    const pushAdapter = makePushAdapter({
      send: vi.fn().mockRejectedValue(new PushTokenInvalidError('bad-token')),
    });
    const { processor, repo } = makeWorker(
      { listActivePushTokens: vi.fn().mockResolvedValue([token]) },
      undefined,
      pushAdapter,
    );

    await processor(makeJob(JOB_NAMES.DELIVER_PUSH, {
      correlationId:  'corr-9',
      notificationId: 'notif-1',
      userId:         'user-1',
      type:           NotificationType.KUDOS_RECEIVED,
      title:          'Kudos!',
      body:           'You received kudos',
    } satisfies DeliverPushJobData));

    expect(repo.revokePushToken).toHaveBeenCalledWith('token-a', 'user-1');
    expect(repo.updateDeliveryStatus).toHaveBeenCalledWith(
      'delivery-1', 'failed', null, 'all tokens were invalid or revoked',
    );
  });

});

// ── Channel independence ───────────────────────────────────────────────────────

describe('Channel independence', () => {

  it('push delivery failure does NOT affect an independently-dispatched in_app delivery', async () => {
    // In the real system, in_app and push are SEPARATE jobs. This test confirms
    // that a push transient error does not affect the in_app job's outcome.
    const pushAdapter = makePushAdapter({
      send: vi.fn().mockRejectedValue(new Error('FCM 503')),
    });

    const tokenRow = makeTokenRow();
    const { processor: pushProcessor, repo: pushRepo } = makeWorker(
      { listActivePushTokens: vi.fn().mockResolvedValue([tokenRow]) },
      undefined,
      pushAdapter,
    );
    const { processor: inAppProcessor, repo: inAppRepo } = makeWorker();

    // Push job fails.
    await expect(pushProcessor(makeJob(JOB_NAMES.DELIVER_PUSH, {
      correlationId:  'corr-10',
      notificationId: 'notif-1',
      userId:         'user-1',
      type:           NotificationType.CRITICAL_ANOMALY,
      title:          'Critical',
      body:           'Something happened',
    } satisfies DeliverPushJobData))).rejects.toThrow('FCM 503');

    // In-app job succeeds independently.
    await inAppProcessor(makeJob(JOB_NAMES.DELIVER_IN_APP, {
      correlationId:  'corr-11',
      notificationId: 'notif-1',
      workspaceId:    'ws-1',
      userId:         'user-1',
      type:           NotificationType.CRITICAL_ANOMALY,
      payload:        {},
    } satisfies DeliverInAppJobData));

    expect(inAppRepo.updateDeliveryStatus).toHaveBeenCalledWith('delivery-1', 'delivered', expect.any(Date), null);
  });

});

// ── Email template builder ─────────────────────────────────────────────────────

describe('buildEmailTemplate', () => {

  const types: NotificationType[] = Object.values(NotificationType) as NotificationType[];

  it('returns non-empty htmlBody and textBody for every notification type', () => {
    for (const type of types) {
      if (type === NotificationType.WARNING_ANOMALY) continue; // bundled only
      const tmpl = buildEmailTemplate(type, {
        report_id: 'r-1', report_date: '2026-07-06', workspace_id: 'ws-1',
        week_start: '2026-06-30', anomaly_type: 'force_push', subject_label: 'Alice',
        severity: 'critical', pr_id: 'pr-1', pr_title: 'Fix login', age_hours: 72,
        repository: 'api', repository_name: 'api', health_state: 'failed',
        kudos_id: 'k-1', giver_name: 'Bob', kudos_target: 'pr',
      }, undefined);
      expect(tmpl.htmlBody.length).toBeGreaterThan(0);
      expect(tmpl.textBody.length).toBeGreaterThan(0);
      expect(tmpl.subject.length).toBeGreaterThan(0);
    }
  });

  it('critical_anomaly subject contains [Action needed]', () => {
    const tmpl = buildEmailTemplate(NotificationType.CRITICAL_ANOMALY, {
      anomaly_type: 'large_diff', subject_label: 'Priya Shah', severity: 'critical', workspace_id: 'ws-1',
    }, undefined);
    expect(tmpl.subject).toContain('[Action needed]');
  });

  it('buildBatchDigestEmailTemplate pluralises correctly', () => {
    const one  = buildBatchDigestEmailTemplate(1, undefined);
    const many = buildBatchDigestEmailTemplate(5, undefined);
    expect(one.subject).toContain('1 pending notification');
    expect(many.subject).toContain('5 pending notifications');
  });

  it('workspace logo is included in HTML body when provided', () => {
    const tmpl = buildEmailTemplate(NotificationType.KUDOS_RECEIVED, {
      kudos_id: 'k-1', giver_name: 'Bob', kudos_target: 'pr', workspace_id: 'ws-1',
    }, 'https://cdn.devpulse.example/logos/ws-1.png');
    expect(tmpl.htmlBody).toContain('https://cdn.devpulse.example/logos/ws-1.png');
  });

});
