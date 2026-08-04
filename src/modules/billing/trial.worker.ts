/**
 * trial.worker.ts — BullMQ worker for Module 12.2 Trial expiry.
 *
 * Job name: billing.trial_expiry_check
 * Schedule: repeatable, every hour (3600s).
 *
 * Finds all workspaces with status='trialing' AND trial_ends_at < now()
 * AND stripe_subscription_id IS NULL, then downgrades each to free.
 *
 * Rules §12.3: job handlers are idempotent.
 * Rules §12.5: propagates correlation IDs.
 * Rules §12.4: completes within 30s for normal batch sizes (up to 500 rows per run).
 * Rules §12.8: repeatable job deduplicated on key — only one active at a time.
 *
 * The job is registered in the application bootstrap (not here); this file
 * exports only the handler factory and registration helper.
 */

import type { Job, Queue, Worker }   from 'bullmq';
import type { TrialService }         from './trial.service.js';

export const TRIAL_EXPIRY_JOB_NAME = 'billing.trial_expiry_check';

// ---------------------------------------------------------------------------
// Deps
// ---------------------------------------------------------------------------

export interface TrialWorkerDeps {
  trialService: TrialService;
  logger: {
    info:  (m: string, ctx?: object) => void;
    error: (m: string, ctx?: object) => void;
  };
}

// ---------------------------------------------------------------------------
// Handler factory
// ---------------------------------------------------------------------------

/**
 * Creates the BullMQ job handler for billing.trial_expiry_check.
 *
 * @example
 * const worker = new Worker(
 *   TRIAL_EXPIRY_JOB_NAME,
 *   createTrialExpiryHandler({ trialService, logger }),
 *   { connection: redisConnection },
 * );
 */
export function createTrialExpiryHandler(deps: TrialWorkerDeps) {
  return async (job: Job): Promise<void> => {
    const correlationId = (job.data as Record<string, unknown>)['correlationId'] ?? job.id;
    deps.logger.info('billing.trial_expiry_check.start', {
      jobId: job.id,
      correlationId,
    });

    const downgraded = await deps.trialService.expireTrials();

    deps.logger.info('billing.trial_expiry_check.done', {
      jobId:       job.id,
      correlationId,
      downgraded,
    });
  };
}

// ---------------------------------------------------------------------------
// Repeatable job registration
// ---------------------------------------------------------------------------

/**
 * Registers the billing.trial_expiry_check repeatable job on the billing queue.
 * Safe to call at startup — BullMQ deduplicates on `{ name, repeat.pattern }`.
 *
 * @example
 * await registerTrialExpiryJob(billingQueue);
 */
export async function registerTrialExpiryJob(queue: Queue): Promise<void> {
  await queue.add(
    TRIAL_EXPIRY_JOB_NAME,
    {},
    {
      repeat: {
        every: 60 * 60 * 1000, // every 1 hour in ms
      },
      jobId: 'billing.trial_expiry_check.repeatable',
    },
  );
}
