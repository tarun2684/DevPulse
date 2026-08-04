/**
 * retention-enforcement.worker.ts
 *
 * BullMQ job: maintenance.enforce_retention
 * Schedule:   daily at 03:00 UTC (after partition-manager at 02:00)
 * Queue:      maintenance
 *
 * Performs per-workspace row-level DELETE of raw_events older than each
 * workspace's configured retention_months.
 *
 * Design rationale:
 *   - Row-level DELETE (not partition DROP) because workspaces can have different
 *     retention windows sharing the same monthly partition.  A workspace with
 *     3-month retention must have its data deleted even while another workspace's
 *     data in the same partition is still within its 24-month window.
 *   - Partition DROP (conservative) is handled by partition-manager.worker which
 *     only drops partitions after ALL workspaces' retention windows have closed.
 *   - Batched deletes (1000 rows per tx) keep transactions short (Rules §5.4.4).
 *   - Idempotent: re-running produces no new side effects (Rules §12.3).
 *
 * Rules §12.2  Job name: maintenance.enforce_retention
 * Rules §12.3  Idempotent (delete already-deleted rows is a no-op)
 * Rules §12.4  Long work is chunked — 1000 rows per batch, loops until done
 * Rules §12.5  Propagates correlationId
 */

import type { DatabaseClient, DatabaseTransaction } from '../../shared/db/types.js';
import type { DataRetentionRepository }  from './data-retention.repository.js';
import type { WorkspaceId }              from '../../shared/types/branded.js';

const BATCH_SIZE = 1_000;     // rows per transaction (keep txns < 1 s)
const MAX_BATCHES = 500;      // safety cap: stop after 500_000 rows per run

export interface RetentionEnforcementDeps {
  db:              DatabaseClient;
  retentionRepo:   DataRetentionRepository;
  withTransaction: DatabaseTransaction;
  logger:          { info: (m: string, ctx?: object) => void;
                     warn: (m: string, ctx?: object) => void;
                     error: (m: string, ctx?: object) => void };
  correlationId?:  string;
}

// ---------------------------------------------------------------------------
// Public handler
// ---------------------------------------------------------------------------

export async function handleEnforceRetention(deps: RetentionEnforcementDeps): Promise<void> {
  const { db, retentionRepo, withTransaction, logger, correlationId } = deps;
  const ctx = { correlationId: correlationId ?? 'unknown', job: 'maintenance.enforce_retention' };

  logger.info('retention-enforcement started', ctx);

  const cutoffs = await retentionRepo.getWorkspaceRetentionCutoffs(db);

  let totalDeleted = 0n;
  const errors: string[] = [];

  for (const { workspace_id, retention_months, cutoff_ts } of cutoffs) {
    const wsCtx = { ...ctx, workspace_id, retention_months };
    logger.info(`retention-enforcement: processing workspace (cutoff=${cutoff_ts.toISOString()})`, wsCtx);

    const job = await retentionRepo.insertJob({
      workspaceId: workspace_id,
      runType:     'scheduled',
      cutoffDate:  cutoff_ts,
    });

    let wsDeleted = 0n;
    let batchCount = 0;

    try {
      // Loop: delete in batches until no more rows qualify
      while (batchCount < MAX_BATCHES) {
        const batchDeleted = await withTransaction(async (tx) =>
          retentionRepo.deleteRawEventsBatch(workspace_id, cutoff_ts, BATCH_SIZE, tx),
        );

        wsDeleted  += batchDeleted;
        batchCount++;

        if (batchDeleted < BigInt(BATCH_SIZE)) break; // done — last batch was partial
      }

      if (batchCount >= MAX_BATCHES) {
        logger.warn(`retention-enforcement: hit MAX_BATCHES for workspace — will continue next run`, wsCtx);
      }

      logger.info(`retention-enforcement: workspace done (deleted=${wsDeleted})`, wsCtx);

      await retentionRepo.updateJobStatus(job.id, 'completed', wsDeleted, 0, 0, null, db);
      totalDeleted += wsDeleted;

    } catch (err) {
      const msg = (err as Error).message;
      logger.error(`retention-enforcement: workspace failed — ${msg}`, wsCtx);
      errors.push(`workspace ${workspace_id}: ${msg}`);
      await retentionRepo.updateJobStatus(job.id, 'failed', wsDeleted, 0, 0, msg, db).catch(() => {});
    }
  }

  if (errors.length > 0) {
    logger.warn(`retention-enforcement completed with ${errors.length} workspace error(s)`, ctx);
    // Do not throw — partial success is still progress.  Failed workspaces will be
    // retried on the next daily run.  Errors are recorded in data_retention_jobs.
  } else {
    logger.info(`retention-enforcement completed (totalDeleted=${totalDeleted})`, ctx);
  }
}

// ---------------------------------------------------------------------------
// BullMQ job registration helper
// ---------------------------------------------------------------------------

export function getRetentionEnforcementJobConfig(): {
  name: string;
  data: Record<string, never>;
  opts: { repeat: { pattern: string }; jobId: string; removeOnComplete: number; removeOnFail: number };
} {
  return {
    name: 'maintenance.enforce_retention',
    data: {},
    opts: {
      repeat:           { pattern: '0 3 * * *' }, // 03:00 UTC daily (after partition-manager)
      jobId:            'retention-enforcement-daily',
      removeOnComplete: 14,
      removeOnFail:     30,
    },
  };
}
