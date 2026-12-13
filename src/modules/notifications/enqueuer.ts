import type { UserId } from '../../shared/types/branded.js';

export type UserNotificationEvent =
  | 'two_fa_grace_reminder'
  | 'gdpr_export_ready'
  | 'gdpr_export_failed'
  | 'gdpr_sla_warning'
  | 'gdpr_sla_breached';

export interface NotificationEnqueuer {
  enqueue(input: {
    type: UserNotificationEvent;
    userId: UserId;
    metadata: Record<string, unknown>;
  }): Promise<void>;
}
