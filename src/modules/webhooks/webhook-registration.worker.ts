/**
 * webhook-registration.worker.ts
 *
 * BullMQ job: integrations.register_webhook
 * Queue:      integrations
 *
 * Responsibilities:
 *   Registers pending webhooks on the platform.  The job is enqueued when:
 *     1. A repository's monitored flag is set to true (by the admin).
 *     2. An admin explicitly triggers a resync (POST /repositories/:id/webhooks/resync).
 *
 * Retry strategy (PRD §2.1 "3 retries over 30 minutes"):
 *   The repository layer handles per-attempt backoff state directly in the
 *   webhooks table (retry_after column).  This worker uses a separate
 *   maintenance.retry_pending_webhooks job that polls for pending rows with
 *   retry_after <= now() rather than BullMQ's native retry, because:
 *     a. The delay schedule is driven by per-row state, not job metadata.
 *     b. Multiple workspaces share the same queue; per-row state is cleaner.
 *
 *   Flow:
 *     integrations.register_webhook job fires → WebhooksService.attemptRegistration()
 *       → success: webhook marked 'registered', repository health = 'healthy'
 *       → failure: webhook marked 'pending' with retry_after set
 *          maintenance.retry_pending_webhooks (every 5 min) re-enqueues this job
 *          up to MAX_REGISTRATION_ATTEMPTS times
 *          final failure: webhook marked 'failed', repository health = 'failed',
 *                         admin notification enqueued
 *
 * Rules §12.2  Job name: integrations.register_webhook
 * Rules §12.3  Idempotent — WebhooksService.attemptRegistration() is idempotent
 * Rules §12.4  Completes within 30 s (single platform API call)
 * Rules §12.5  Logs start/end/outcome with correlationId
 * Rules §12.7  3 application-level retries; exhausted → DLQ not used here
 *              (per-row state table is the authoritative retry tracker)
 */

import type { WebhooksService }        from './webhooks.service.js';
import type { WebhookId }              from './webhooks.repository.js';

export interface RegisterWebhookJobData {
  webhookId:    string;
  workspaceId:  string;
  repositoryId: string;
  correlationId?: string;
}

export interface WebhookRegistrationWorkerDeps {
  webhooksService: WebhooksService;
  logger: {
    info:  (m: string, ctx?: object) => void;
    warn:  (m: string, ctx?: object) => void;
    error: (m: string, ctx?: object) => void;
  };
}

// ---------------------------------------------------------------------------
// Handler — called by BullMQ worker host
// ---------------------------------------------------------------------------

/**
 * Processes an integrations.register_webhook job.
 *
 * @example job data
 * {
 *   "webhookId":    "3fa85f64-...",
 *   "workspaceId":  "a1b2c3d4-...",
 *   "repositoryId": "d4e5f6a7-...",
 *   "correlationId": "01HZWG9F8K3N2P4R5T6V7W8Y9Z"
 * }
 */
export async function handleRegisterWebhook(
  data: RegisterWebhookJobData,
  deps: WebhookRegistrationWorkerDeps,
): Promise<void> {
  const { webhooksService, logger } = deps;
  const ctx = {
    job:          'integrations.register_webhook',
    webhookId:    data.webhookId,
    repositoryId: data.repositoryId,
    correlationId: data.correlationId ?? 'unknown',
  };

  logger.info('webhook-registration: starting', ctx);

  const success = await webhooksService.attemptRegistration(data.webhookId as WebhookId);

  if (success) {
    logger.info('webhook-registration: registered successfully', ctx);
  } else {
    logger.warn('webhook-registration: attempt failed (retry scheduled or exhausted)', ctx);
  }
}

// ---------------------------------------------------------------------------
// Maintenance job: retry_pending_webhooks
// Runs every 5 minutes; picks up pending webhooks whose retry_after <= now().
// ---------------------------------------------------------------------------

/**
 * BullMQ job: maintenance.retry_pending_webhooks
 * Queue:      maintenance
 * Schedule:   every 5 minutes
 *
 * Finds pending webhooks due for retry and enqueues
 * integrations.register_webhook jobs for them.
 */
export interface RetryPendingWebhooksJobDeps {
  webhooksRepo: import('./webhooks.repository.js').WebhooksRepository;
  enqueueRegisterWebhook: (data: RegisterWebhookJobData) => Promise<void>;
  logger: {
    info:  (m: string, ctx?: object) => void;
    warn:  (m: string, ctx?: object) => void;
    error: (m: string, ctx?: object) => void;
  };
  correlationId?: string;
}

export async function handleRetryPendingWebhooks(
  deps: RetryPendingWebhooksJobDeps,
): Promise<void> {
  const { webhooksRepo, enqueueRegisterWebhook, logger, correlationId } = deps;
  const ctx = { job: 'maintenance.retry_pending_webhooks', correlationId: correlationId ?? 'unknown' };

  logger.info('retry-pending-webhooks: starting', ctx);

  const BATCH_LIMIT = 50;
  const now = new Date();

  const pendingWebhooks = await webhooksRepo.listDueForRetry(now, BATCH_LIMIT);

  if (pendingWebhooks.length === 0) {
    logger.info('retry-pending-webhooks: no webhooks due for retry', ctx);
    return;
  }

  logger.info(`retry-pending-webhooks: found ${pendingWebhooks.length} webhooks due for retry`, ctx);

  let enqueued = 0;
  let errored  = 0;

  for (const wh of pendingWebhooks) {
    try {
      await enqueueRegisterWebhook({
        webhookId:    wh.id as string,
        workspaceId:  wh.workspace_id as string,
        repositoryId: wh.repository_id as string,
        correlationId: correlationId,
      });
      enqueued++;
    } catch (err) {
      errored++;
      logger.error(`retry-pending-webhooks: failed to enqueue webhook ${wh.id as string}`, {
        ...ctx,
        webhookId: wh.id as string,
        error: (err as Error).message,
      });
    }
  }

  logger.info(`retry-pending-webhooks: done (enqueued=${enqueued}, errors=${errored})`, ctx);
}

// ---------------------------------------------------------------------------
// Job config helpers (used by app bootstrap to register BullMQ repeatable jobs)
// ---------------------------------------------------------------------------

export function getRegisterWebhookJobName(): string {
  return 'integrations.register_webhook';
}

export function getRetryPendingWebhooksJobConfig(): {
  name: string;
  data: Record<string, never>;
  opts: { repeat: { pattern: string }; jobId: string; removeOnComplete: number; removeOnFail: number };
} {
  return {
    name: 'maintenance.retry_pending_webhooks',
    data: {},
    opts: {
      repeat:           { pattern: '*/5 * * * *' }, // every 5 minutes
      jobId:            'retry-pending-webhooks',
      removeOnComplete: 5,
      removeOnFail:     20,
    },
  };
}
