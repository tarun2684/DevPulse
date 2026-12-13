import { Worker, Job } from 'bullmq';
import { logger } from '../../shared/logger.js';
import type { RedisOptions } from 'ioredis';

/**
 * Helper to create and register a BullMQ worker.
 * All workers share the same Redis connection options.
 */
export function registerWorker<T>(
  name: string,
  processor: (job: Job<T>) => Promise<void>,
  connection: RedisOptions,
) {
  const worker = new Worker(name, processor, { connection });
  worker.on('completed', (job) => {
    logger.info({ jobId: job.id, queue: name }, 'BullMQ job completed');
  });
  worker.on('failed', (job, err) => {
    logger.error({ jobId: job?.id, queue: name, err }, 'BullMQ job failed');
  });
  return worker;
}
