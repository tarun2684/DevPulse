/**
 * classification.worker.ts — BullMQ worker for ingestion.classify (PRD §2.6).
 *
 * Triggered by normalization.service.ts after each commit row is persisted.
 * On LLM provider error: falls back to 'unclassified', marks the job failed
 * so BullMQ retries with exponential backoff (max 5 attempts).
 * Never blocks the ingestion pipeline (setImmediate enqueue in normalization).
 */

import type { Job } from 'bullmq';
import type { ClassificationService } from './classification.service.js';

export interface ClassifyJobData {
  commitId:    string;
  workspaceId: string;
  correlationId?: string;
}

export interface ClassifyWorkerDeps {
  classificationService: ClassificationService;
  logger: {
    info:  (m: string, ctx?: object) => void;
    warn:  (m: string, ctx?: object) => void;
    error: (m: string, ctx?: object) => void;
  };
}

/** BullMQ job config for ingestion.classify */
export function getClassifyJobConfig() {
  return {
    attempts: 5,
    backoff: {
      type:  'exponential',
      delay: 10_000, // 10 s → 20 s → 40 s → 80 s → 160 s
    },
    removeOnComplete: { count: 500 },
    removeOnFail:     { count: 200 },
  };
}

/** Factory returns the BullMQ processor function. */
export function createClassifyHandler(deps: ClassifyWorkerDeps) {
  const { classificationService, logger } = deps;

  return async (job: Job<ClassifyJobData>): Promise<void> => {
    const { commitId, workspaceId, correlationId } = job.data;
    const ctx = { commitId, workspaceId, correlationId, attempt: job.attemptsMade };

    logger.info('classification: starting', ctx);

    const result = await classificationService.classifyCommit(commitId);

    if (result.tag === 'unclassified' && job.attemptsMade < (job.opts.attempts ?? 5) - 1) {
      // Re-throw to trigger BullMQ retry — the service already wrote 'unclassified'
      // as a safety net, but we want the LLM to have another chance.
      throw new Error('classification: LLM returned unclassified — will retry');
    }

    logger.info('classification: complete', {
      ...ctx,
      tag:       result.tag,
      confidence: result.confidence,
      fromCache: result.fromCache,
      lowConf:   result.lowConf,
    });
  };
}
