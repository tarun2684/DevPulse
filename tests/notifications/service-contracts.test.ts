import { describe, expect, it, vi } from 'vitest';
import { NotificationsService, type NotificationsServiceDeps } from '../../src/modules/notifications/notifications.service.js';
import { NotificationType } from '../../src/modules/notifications/types.js';
import { toUserId, toWorkspaceId } from '../../src/shared/types/branded.js';

function makeService(overrides: {
  notificationsRepo?: Record<string, unknown>;
  emailSender?: { send: ReturnType<typeof vi.fn> };
} = {}) {
  const notificationsRepo = {
    getPreference: vi.fn().mockResolvedValue(null),
    insertDelivered: vi.fn().mockResolvedValue({ id: 'notification-1' }),
    insertBatched: vi.fn().mockResolvedValue({ id: 'batch-1' }),
    listUsersByRoles: vi.fn().mockResolvedValue([
      { userId: toUserId('user-1'), email: 'admin@example.com', membershipId: 'membership-1' },
    ]),
    listUsersByIds: vi.fn().mockResolvedValue([
      { userId: toUserId('user-1'), email: 'admin@example.com' },
    ]),
    ...overrides.notificationsRepo,
  };
  const emailSender = overrides.emailSender ?? { send: vi.fn().mockResolvedValue({ messageId: 'mail-1' }) };
  const service = new NotificationsService({
    notificationsRepo,
    workspacesRepo: { findById: vi.fn().mockResolvedValue({ timezone: 'UTC' }) },
    emailSender,
    logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  } as unknown as NotificationsServiceDeps);

  return { service, notificationsRepo, emailSender };
}

describe('NotificationsService public contracts', () => {
  it('resolves workspace admins for enqueueForAdmins', async () => {
    const { service, notificationsRepo } = makeService();
    const workspaceId = toWorkspaceId('3fa85f64-5717-4562-b3fc-2c963f66afa6');

    await service.enqueueForAdmins(workspaceId, NotificationType.AI_COST_ALERT, {
      workspace_id: workspaceId,
      current_month_cost_cents: 90,
      monthly_cost_cap_cents: 100,
      threshold_pct: 90,
      auto_disabled: false,
    });

    expect(notificationsRepo.listUsersByRoles).toHaveBeenCalledWith(workspaceId, ['admin']);
    expect(notificationsRepo.insertDelivered).toHaveBeenCalled();
  });

  it('resolves user IDs in the workspace for scheduled-export alerts', async () => {
    const { service, notificationsRepo } = makeService();
    const workspaceId = '3fa85f64-5717-4562-b3fc-2c963f66afa6';
    const userId = toUserId('user-1');

    await service.enqueue({
      type: NotificationType.SCHEDULED_EXPORT_FAILED,
      workspaceId,
      recipients: [{ userId }],
      payload: {
        workspace_id: workspaceId,
        scheduled_export_id: '550e8400-e29b-41d4-a716-446655440000',
        kind: 'metrics_csv',
        error_summary: 'Export failed',
      },
    });

    expect(notificationsRepo.listUsersByIds).toHaveBeenCalledWith(toWorkspaceId(workspaceId), [userId]);
    expect(notificationsRepo.insertDelivered).toHaveBeenCalled();
  });

  it('sends scheduled export delivery emails to external recipients without creating in-app rows', async () => {
    const { service, notificationsRepo, emailSender } = makeService();

    await service.enqueueExternalEmail({
      type: NotificationType.SCHEDULED_EXPORT_DELIVERED,
      workspaceId: toWorkspaceId('3fa85f64-5717-4562-b3fc-2c963f66afa6'),
      toEmail: 'stakeholder@example.com',
      payload: {
        workspace_id: '3fa85f64-5717-4562-b3fc-2c963f66afa6',
        scheduled_export_id: '550e8400-e29b-41d4-a716-446655440000',
        export_job_id: '9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d',
        kind: 'metrics_csv',
        download_url: 'https://downloads.example.com/export.csv',
        expires_at: '2026-11-19T00:00:00.000Z',
      },
    });

    expect(emailSender.send).toHaveBeenCalledWith(expect.objectContaining({
      to: 'stakeholder@example.com',
      subject: expect.stringContaining('metrics_csv'),
      htmlBody: expect.stringContaining('Download your export'),
    }));
    expect(notificationsRepo.insertDelivered).not.toHaveBeenCalled();
  });

  it('uses the supplied anomaly email copy as escaped HTML and plain text', async () => {
    const { service, emailSender } = makeService();

    await service.deliverImmediate({
      workspaceId: toWorkspaceId('3fa85f64-5717-4562-b3fc-2c963f66afa6'),
      userId: toUserId('user-1'),
      userEmail: 'admin@example.com',
      type: 'anomaly_critical',
      payload: {},
      email: { subject: 'Anomaly alert', body: 'Review <critical> event' },
      channels: ['email'],
    });

    expect(emailSender.send).toHaveBeenCalledWith(expect.objectContaining({
      subject: 'Anomaly alert',
      htmlBody: expect.stringContaining('Review &lt;critical&gt; event'),
      textBody: 'Review <critical> event',
    }));
  });
});
