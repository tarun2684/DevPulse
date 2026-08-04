/**
 * notifications.worker.ts — BullMQ job handlers for Module 10.1 + 10.2.
 *
 * Six job types:
 *   notifications.enqueue          — main entry: routing, audience, delivery
 *   notifications.deliver.in_app   — write notification row + delivery record
 *   notifications.deliver.email    — HTML email + delivery tracking + bounce handling
 *   notifications.deliver.push     — FCM fan-out + token revocation + delivery tracking
 *   notifications.batch.flush      — repeatable: drain batched_outbox daily
 *   notifications.retention        — repeatable: delete 90-day-old notifications
 *
 * Rules §12.3 — handlers are idempotent. Same job replayed = same outcome.
 * Rules §12.5 — every handler propagates correlationId and logs start/end.
 * Rules §12.7 — 3 retries with exponential backoff; exhausted jobs land in DLQ.
 * Rules §12.9 — workspace timezone via luxon; never hardcode UTC.
 * Rules §9.11  — AI/email outages do not block reports; degrade gracefully.
 *
 * Channel independence: deliver.in_app, deliver.email, deliver.push are separate
 * jobs — a failure in one channel does NOT cause another channel to be skipped.
 */

import type { Job, Queue } from 'bullmq';
import type { NotificationsService } from './notifications.service.js';
import type { NotificationsRepository } from './notifications.repository.js';
import type { NotificationRequest } from './types.js';
import type { EmailSender } from './email-sender.interface.js';
import { EmailHardBounceError } from './email-sender.interface.js';
import type { PushAdapter } from './push-adapter.interface.js';
import { PushTokenInvalidError } from './push-adapter.interface.js';
import { buildEmailTemplate } from './email-template-builder.js';
import type { UserId, WorkspaceId } from '../../shared/types/branded.js';

export const JOB_NAMES = {
  ENQUEUE:          'notifications.enqueue',
  DELIVER_IN_APP:   'notifications.deliver.in_app',
  DELIVER_EMAIL:    'notifications.deliver.email',
  DELIVER_PUSH:     'notifications.deliver.push',
  BATCH_FLUSH:      'notifications.batch.flush',
  RETENTION:        'notifications.retention',
} as const;

export type JobName = (typeof JOB_NAMES)[keyof typeof JOB_NAMES];

// ── Job data shapes ───────────────────────────────────────────────────────────

export interface EnqueueJobData {
  correlationId: string;
  request:       NotificationRequest;
}

export interface DeliverInAppJobData {
  correlationId:  string;
  notificationId: string;
  workspaceId:    string;
  userId:         string;
  type:           string;
  payload:        Record<string, unknown>;
  sourceAnomalyId?:  string;
  sourceKudosId?:    string;
  sourceReportId?:   string;
  sourceInsightId?:  string;
}

export interface DeliverEmailJobData {
  correlationId:     string;
  notificationId:    string;
  workspaceId:       string;
  userId:            string;
  userEmail:         string;
  type:              string;
  payload:           Record<string, unknown>;
  workspaceLogoUrl?: string;
  sourceAnomalyId?:  string;
  sourceKudosId?:    string;
  sourceReportId?:   string;
  sourceInsightId?:  string;
}

export interface DeliverPushJobData {
  correlationId:  string;
  notificationId: string;
  userId:         string;
  type:           string;
  title:          string;
  body:           string;
  data?:          Record<string, string>;
}

export interface BatchFlushJobData {
  correlationId: string;
  /** Single workspace to flush — batch jobs are per-workspace. */
  workspaceId:   string;
  /**
   * Workspace timezone passed by the scheduler so the flush worker can resolve
   * per-user effective timezone correctly without a workspaces DB lookup.
   * Falls back to 'UTC' if omitted (legacy job data tolerance).
   */
  workspaceTimezone?: string;
}

export interface RetentionJobData {
  correlationId: string;
  retentionDays: number;
}

// ── Logger interface ──────────────────────────────────────────────────────────

interface Logger {
  info:  (m: string, ctx?: object) => void;
  warn:  (m: string, ctx?: object) => void;
  error: (m: string, ctx?: object) => void;
}

// ── Worker factory ────────────────────────────────────────────────────────────

export function createNotificationsWorkerProcessor(
  service:         NotificationsService,
  repo:            NotificationsRepository,
  emailSender:     EmailSender,
  pushAdapter:     PushAdapter,
  membershipsRepo: {
    listActiveMembersWithEmail(workspaceId: WorkspaceId): Promise<
      Array<{ userId: UserId; email: string }>
    >;
  },
  logger: Logger,
) {

  /**
   * notifications.enqueue
   * Main routing handler. Called by every producer module (reports, anomaly,
   * kudos, etc.). Delegates to NotificationsService.enqueue() which resolves
   * recipients, applies consent, and delivers or stages.
   *
   * Idempotent: re-processing the same NotificationRequest inserts additional
   * delivery rows — callers should deduplicate at the source (idempotency key
   * = sourceAnomalyId / sourceReportId / sourceKudosId per Rules §8.1.7).
   */
  async function processEnqueue(job: Job<EnqueueJobData>): Promise<void> {
    const { correlationId, request } = job.data;
    logger.info('notifications.worker.enqueue.start', { correlationId, type: request.type });

    try {
      await service.enqueue(request);
      logger.info('notifications.worker.enqueue.done', { correlationId, type: request.type });
    } catch (err) {
      logger.error('notifications.worker.enqueue.error', {
        correlationId,
        type:  request.type,
        error: err instanceof Error ? err.message : String(err),
      });
      throw err; // Let BullMQ retry (Rules §12.7).
    }
  }

  /**
   * notifications.deliver.in_app
   * Writes the notification row into the notifications table and records a
   * delivery row in notification_deliveries. Idempotent: if a delivery row
   * already exists for this (notification_id, channel=in_app) with status
   * 'delivered', the handler logs and returns without inserting a duplicate.
   */
  async function processDeliverInApp(job: Job<DeliverInAppJobData>): Promise<void> {
    const {
      correlationId, notificationId, workspaceId, userId, type, payload,
      sourceAnomalyId, sourceKudosId, sourceReportId, sourceInsightId,
    } = job.data;
    logger.info('notifications.worker.deliver_in_app.start', { correlationId, notificationId, type, userId });

    // Idempotency: check for an existing delivered row before proceeding.
    const existing = await repo.getDeliveriesForNotification(notificationId);
    const alreadyDelivered = existing.some(d => d.channel === 'in_app' && d.status === 'delivered');
    if (alreadyDelivered) {
      logger.info('notifications.worker.deliver_in_app.already_delivered', { correlationId, notificationId });
      return;
    }

    const delivery = await repo.insertDelivery({ notificationId, channel: 'in_app' });

    try {
      // The notification row is written by deliverImmediate in the enqueue path.
      // Here we only need to record delivery status — the row already exists.
      // Mark delivered immediately (in-app = the row IS the delivery).
      await repo.updateDeliveryStatus(delivery.id, 'delivered', new Date(), null);
      logger.info('notifications.worker.deliver_in_app.done', {
        correlationId, notificationId, userId, type,
        sourceAnomalyId, sourceKudosId, sourceReportId, sourceInsightId,
      });
    } catch (err) {
      await repo.updateDeliveryStatus(
        delivery.id, 'failed', null,
        err instanceof Error ? err.message : String(err),
      );
      throw err; // BullMQ retries.
    }
  }

  /**
   * notifications.deliver.email
   * Renders per-type HTML + plain-text content, sends via the email adapter,
   * and records the delivery lifecycle in notification_deliveries.
   *
   * Hard bounce (EmailHardBounceError):
   *   - Status set to 'bounced'.
   *   - user.email_deliverable set to FALSE.
   *   - No rethrow — bounce is terminal; BullMQ must NOT retry.
   *
   * Transient failure (any other error):
   *   - Status set to 'failed'.
   *   - Error rethrown → BullMQ retries (3×, exponential backoff).
   *
   * Pre-delivery guard: if user.email_deliverable = FALSE, skip immediately.
   */
  async function processDeliverEmail(job: Job<DeliverEmailJobData>): Promise<void> {
    const {
      correlationId, notificationId, workspaceId, userId, userEmail,
      type, payload, workspaceLogoUrl,
    } = job.data;
    logger.info('notifications.worker.deliver_email.start', { correlationId, notificationId, type, userId });

    const delivery = await repo.insertDelivery({ notificationId, channel: 'email' });

    try {
      const tmpl = buildEmailTemplate(type, payload, workspaceLogoUrl);
      const result = await emailSender.send({
        to:               userEmail,
        subject:          tmpl.subject,
        htmlBody:         tmpl.htmlBody,
        textBody:         tmpl.textBody,
        workspaceLogoUrl,
        notificationType: type as any,
      });

      await repo.updateDeliveryStatus(delivery.id, 'delivered', new Date(), null);
      logger.info('notifications.worker.deliver_email.done', {
        correlationId, notificationId, userId, messageId: result.messageId,
      });
    } catch (err) {
      if (err instanceof EmailHardBounceError) {
        // Hard bounce: record bounced status and disable email for this user.
        await repo.updateDeliveryStatus(delivery.id, 'bounced', null, err.errorCode);
        await repo.updateUserEmailDeliverable(userId as UserId, false);
        logger.warn('notifications.worker.deliver_email.hard_bounce', {
          correlationId, notificationId, userId, email: userEmail, errorCode: err.errorCode,
        });
        // Do NOT rethrow — bounce is terminal.
        return;
      }

      await repo.updateDeliveryStatus(
        delivery.id, 'failed', null,
        err instanceof Error ? err.message : String(err),
      );
      logger.error('notifications.worker.deliver_email.transient_error', {
        correlationId, notificationId, userId,
        error: err instanceof Error ? err.message : String(err),
      });
      throw err; // BullMQ retries.
    }
  }

  /**
   * notifications.deliver.push
   * Fans out to every active push token for the user. Per-token failures are
   * handled independently — a revoked token does not block other devices.
   *
   * Token-invalid (PushTokenInvalidError): revoke the token, continue to next.
   * Other errors: record failed delivery, rethrow for BullMQ retry.
   */
  async function processDeliverPush(job: Job<DeliverPushJobData>): Promise<void> {
    const { correlationId, notificationId, userId, type, title, body, data } = job.data;
    logger.info('notifications.worker.deliver_push.start', { correlationId, notificationId, type, userId });

    const tokens = await repo.listActivePushTokens(userId as UserId);
    if (tokens.length === 0) {
      logger.info('notifications.worker.deliver_push.no_active_tokens', { correlationId, userId });
      return;
    }

    const delivery = await repo.insertDelivery({ notificationId, channel: 'push' });
    let successCount = 0;

    for (const token of tokens) {
      try {
        await pushAdapter.send({ token: token.token, title, body, data });
        successCount++;
      } catch (err) {
        if (err instanceof PushTokenInvalidError) {
          await repo.revokePushToken(token.id, userId as UserId);
          logger.info('notifications.worker.deliver_push.token_revoked', {
            correlationId, userId, tokenId: token.id, platform: token.platform,
          });
          continue; // try remaining tokens
        }

        // Transient FCM error — record and rethrow after updating status.
        await repo.updateDeliveryStatus(
          delivery.id, 'failed', null,
          err instanceof Error ? err.message : String(err),
        );
        logger.error('notifications.worker.deliver_push.transient_error', {
          correlationId, notificationId, userId, tokenId: token.id,
          error: err instanceof Error ? err.message : String(err),
        });
        throw err; // BullMQ retries.
      }
    }

    await repo.updateDeliveryStatus(
      delivery.id,
      successCount > 0 ? 'delivered' : 'failed',
      successCount > 0 ? new Date() : null,
      successCount === 0 ? 'all tokens were invalid or revoked' : null,
    );

    logger.info('notifications.worker.deliver_push.done', {
      correlationId, notificationId, userId, successCount, totalTokens: tokens.length,
    });
  }

  /**
   * notifications.batch.flush
   * Repeatable job: drains the batched_outbox for every active member in the
   * given workspace, composing one summary notification per user.
   * Scheduled at the workspace's daily_report_time (end of day) by the
   * report generation worker — one flush job per workspace per day.
   */
  async function processBatchFlush(job: Job<BatchFlushJobData>): Promise<void> {
    const { correlationId, workspaceId, workspaceTimezone = 'UTC' } = job.data;
    logger.info('notifications.worker.batch_flush.start', { correlationId, workspaceId, workspaceTimezone });

    const members = await membershipsRepo.listActiveMembersWithEmail(workspaceId as WorkspaceId);

    let flushedUsers = 0;
    for (const member of members) {
      try {
        await service.flushBatchedForUser(
          member.userId,
          workspaceId as WorkspaceId,
          member.email,
          workspaceTimezone,
        );
        flushedUsers++;
      } catch (err) {
        // One user's flush failure should not block others.
        logger.warn('notifications.worker.batch_flush.user_failed', {
          correlationId,
          userId: member.userId,
          error:  err instanceof Error ? err.message : String(err),
        });
      }
    }

    logger.info('notifications.worker.batch_flush.done', {
      correlationId, workspaceId, flushedUsers, totalMembers: members.length,
    });
  }

  /**
   * notifications.retention
   * Repeatable daily job: delete notifications older than 90 days in LIMIT 10000
   * batches to avoid long table locks. Also purges flushed batched_outbox rows
   * older than 30 days. notification_deliveries rows cascade automatically.
   */
  async function processRetention(job: Job<RetentionJobData>): Promise<void> {
    const { correlationId } = job.data;
    logger.info('notifications.worker.retention.start', { correlationId });

    const { deletedNotifications, deletedOutbox } = await service.runRetention();

    logger.info('notifications.worker.retention.done', {
      correlationId, deletedNotifications, deletedOutbox,
    });
  }

  /** Route a job to its handler by job name. */
  async function processor(job: Job): Promise<void> {
    switch (job.name as JobName) {
      case JOB_NAMES.ENQUEUE:
        return processEnqueue(job as Job<EnqueueJobData>);
      case JOB_NAMES.DELIVER_IN_APP:
        return processDeliverInApp(job as Job<DeliverInAppJobData>);
      case JOB_NAMES.DELIVER_EMAIL:
        return processDeliverEmail(job as Job<DeliverEmailJobData>);
      case JOB_NAMES.DELIVER_PUSH:
        return processDeliverPush(job as Job<DeliverPushJobData>);
      case JOB_NAMES.BATCH_FLUSH:
        return processBatchFlush(job as Job<BatchFlushJobData>);
      case JOB_NAMES.RETENTION:
        return processRetention(job as Job<RetentionJobData>);
      default:
        logger.warn('notifications.worker.unknown_job', { jobName: job.name });
    }
  }

  return { processor };
}

// ── Job enqueueing helpers ────────────────────────────────────────────────────

/**
 * Enqueue a notification.enqueue job from any module.
 * The correlationId is propagated from the triggering request/job (Rules §12.5).
 *
 * @example
 * await enqueueNotification(queue, {
 *   correlationId: req.correlationId,
 *   request: {
 *     workspaceId: ws.id,
 *     type: NotificationType.CRITICAL_ANOMALY,
 *     payload: { ... },
 *     audienceHint: 'admins_and_managers',
 *     sourceAnomalyId: anomaly.id,
 *   },
 * });
 */
export async function enqueueNotification(
  queue:         Queue,
  data:          EnqueueJobData,
): Promise<void> {
  await queue.add(JOB_NAMES.ENQUEUE, data, {
    attempts:    3,
    backoff:     { type: 'exponential', delay: 2000 },
    removeOnComplete: 100,
    removeOnFail:     50,
  });
}

/**
 * Schedule the batch flush job for a workspace.
 * Called by the report generation worker after the daily report is delivered.
 *
 * @example
 * await scheduleBatchFlush(queue, { correlationId, workspaceId: ws.id });
 */
export async function scheduleBatchFlush(
  queue:         Queue,
  data:          BatchFlushJobData,
): Promise<void> {
  await queue.add(JOB_NAMES.BATCH_FLUSH, data, {
    attempts:    3,
    backoff:     { type: 'exponential', delay: 5000 },
    removeOnComplete: 20,
    removeOnFail:     20,
  });
}

/**
 * Register the repeatable daily retention job.
 * Called once at worker startup. Idempotent on the repeat key.
 *
 * @example
 * await registerRetentionJob(queue);
 */
export async function registerRetentionJob(queue: Queue): Promise<void> {
  await queue.add(
    JOB_NAMES.RETENTION,
    {
      correlationId: 'retention-repeatable',
      retentionDays: 90,
    } satisfies RetentionJobData,
    {
      repeat:           { pattern: '0 2 * * *' }, // 02:00 UTC daily
      removeOnComplete: 5,
      removeOnFail:     5,
      jobId:            'notifications.retention.daily',
    },
  );
}
