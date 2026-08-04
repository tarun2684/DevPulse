/**
 * normalization.worker.ts
 *
 * BullMQ job: ingestion.normalize
 * Queue:      ingestion
 *
 * Thin BullMQ handler that delegates to NormalizationService.normalizeRawEvent().
 * All pipeline logic lives in the service; the worker owns only job lifecycle,
 * logging, and the job-config export.
 *
 * Rules §12.2  Job name: ingestion.normalize
 * Rules §12.3  Idempotent — NormalizationService uses ON CONFLICT DO NOTHING
 * Rules §12.4  Completes within 30 s (single event; commits loop is bounded)
 * Rules §12.5  Logs start/end/outcome with correlationId
 * Rules §12.7  3 retries with exponential backoff (BullMQ default)
 */

import type { NormalizationService, NormalizationResult }   from './normalization.service.js';

// ---------------------------------------------------------------------------
// Job data
// ---------------------------------------------------------------------------

export interface NormalizeJobData {
  /** BIGINT raw_events.id serialized as string (JSON doesn't support bigint). */
  rawEventId:    string;
  workspaceId:   string;
  correlationId?: string;
}

// Re-export ForcePushAlertData for backwards compat with any callers
export type { ForcePushAlertData as ForcePushAlertPayload } from './normalization.service.js';

// ---------------------------------------------------------------------------
// Worker dependencies
// ---------------------------------------------------------------------------

export interface NormalizationWorkerDeps {
  normalizationService: NormalizationService;
  logger: {
    info:  (m: string, ctx?: object) => void;
    warn:  (m: string, ctx?: object) => void;
    error: (m: string, ctx?: object) => void;
  };
}

// ---------------------------------------------------------------------------
// Handler
// ---------------------------------------------------------------------------

/**
 * Processes an ingestion.normalize BullMQ job.
 *
 * @example job data
 * {
 *   "rawEventId":    "847234",
 *   "workspaceId":  "a1b2c3d4-e5f6-7890-abcd-ef1234567890",
 *   "correlationId": "01HZWG9F8K3N2P4R5T6V7W8Y9Z"
 * }
 */
export async function handleNormalize(
  data: NormalizeJobData,
  deps: NormalizationWorkerDeps,
): Promise<NormalizationResult> {
  const { normalizationService, logger } = deps;
  const rawEventId = BigInt(data.rawEventId);
  const ctx = {
    job:           'ingestion.normalize',
    rawEventId:    data.rawEventId,
    workspaceId:   data.workspaceId,
    correlationId: data.correlationId ?? 'unknown',
  };

  logger.info('normalization-worker: starting', ctx);

  const result = await normalizationService.normalizeRawEvent(rawEventId, data.correlationId);

  switch (result.outcome) {
    case 'normalized':
      logger.info('normalization-worker: completed', {
        ...ctx,
        outcome:          result.outcome,
        normalizedId:     result.normalizedEventId,
        commitsInserted:  result.commitsInserted,
        commitsExcluded:  result.commitsExcluded,
        issueRefs:        result.issueRefsInserted,
      });
      break;

    case 'duplicate':
      logger.info('normalization-worker: duplicate — skipped', { ...ctx, outcome: result.outcome });
      break;

    case 'dropped_consent':
      logger.info('normalization-worker: dropped — author consent paused', { ...ctx, outcome: result.outcome });
      break;

    case 'dropped_unsupported':
      logger.info('normalization-worker: dropped — unsupported event type', { ...ctx, outcome: result.outcome });
      break;

    case 'dropped_no_commits':
      logger.info('normalization-worker: dropped — all commits excluded by rules', {
        ...ctx, outcome: result.outcome, excluded: result.commitsExcluded,
      });
      break;

    case 'error':
      logger.error('normalization-worker: error', { ...ctx, outcome: result.outcome, reason: result.errorMessage });
      // Re-throw so BullMQ applies retry/DLQ semantics
      throw new Error(result.errorMessage ?? 'Normalization failed');
  }

  return result;
}

// ---------------------------------------------------------------------------
// BullMQ job config
// ---------------------------------------------------------------------------

export function getNormalizeJobName(): string {
  return 'ingestion.normalize';
}

export function getNormalizeJobConfig(): {
  name:  string;
  opts:  { attempts: number; backoff: { type: string; delay: number }; removeOnComplete: number; removeOnFail: number };
} {
  return {
    name: 'ingestion.normalize',
    opts: {
      attempts:         3,
      backoff:          { type: 'exponential', delay: 2_000 },
      removeOnComplete: 100,    // keep last 100 completed jobs for debugging
      removeOnFail:     50,     // keep last 50 failed jobs; DLQ handles overflow
    },
  };
}
