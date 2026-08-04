/**
 * partition-manager.worker.ts
 *
 * BullMQ job: maintenance.manage_partitions
 * Schedule:   daily at 02:00 UTC (low-traffic window)
 * Queue:      maintenance
 *
 * Responsibilities:
 *   1. CREATE future partitions (current + next 2 months) using IF NOT EXISTS.
 *   2. DROP expired partitions — a partition is safe to drop only when its
 *      entire date range is past MAX(retention_months) across ALL active
 *      workspaces.  This is the conservative (safe) policy: we keep data
 *      until the last workspace's retention window closes.  Per-workspace
 *      row-level cleanup is handled separately by retention-enforcement.worker.
 *
 * DDL Exception (Rules §5.1.1):
 *   CREATE TABLE ... PARTITION OF and DROP TABLE are PostgreSQL DDL statements,
 *   not DML (SELECT|INSERT|UPDATE|DELETE|MERGE).  They cannot be expressed as
 *   static parameterised SQL files because the table name must be constructed
 *   dynamically.  Dynamic EXECUTE is used here with documented justification.
 *   No user input is ever interpolated — names derive only from hardcoded
 *   format strings and computed dates (format: raw_events_YYYY_MM).
 *
 * Rules enforced:
 * §12.2   Job name: maintenance.manage_partitions
 * §12.3   Idempotent: IF NOT EXISTS prevents double-creation; DROP checks bound.
 * §12.4   Handler completes quickly (partition ops are DDL, sub-second each).
 * §12.5   Logs start/end/outcome with correlationId.
 * §12.8   Repeatable job deduplicated by stable jobId.
 */

import { DateTime } from 'luxon';
import type { DatabaseClient, DatabaseTransaction } from '../../shared/db/types.js';
import type { RawEventsRepository }      from './raw-events.repository.js';
import type { DataRetentionRepository }  from './data-retention.repository.js';

const PARTITION_PREFIX          = 'raw_events_';
const MONTHS_AHEAD_TO_CREATE    = 2;
const PARTITION_DROP_BUFFER_MOS = 1; // extra safety buffer past max retention

export interface PartitionManagerDeps {
  db:              DatabaseClient;
  rawEventsRepo:   RawEventsRepository;
  retentionRepo:   DataRetentionRepository;
  withTransaction: DatabaseTransaction;
  logger:          { info: (m: string, ctx?: object) => void;
                     warn: (m: string, ctx?: object) => void;
                     error: (m: string, ctx?: object) => void };
  correlationId?:  string;
}

// ---------------------------------------------------------------------------
// Public handler (called by BullMQ worker host)
// ---------------------------------------------------------------------------

export async function handleManagePartitions(deps: PartitionManagerDeps): Promise<void> {
  const { db, rawEventsRepo, retentionRepo, withTransaction, logger, correlationId } = deps;
  const ctx = { correlationId: correlationId ?? 'unknown', job: 'maintenance.manage_partitions' };

  logger.info('partition-manager started', ctx);

  // Two separate job records: one for creates, one for drops.
  // run_type 'partition_create' and 'partition_drop' are distinct audit entries
  // so the admin log clearly shows which operation ran and what it did.
  const createJob = await retentionRepo.insertJob({ workspaceId: null, runType: 'partition_create', cutoffDate: null });

  let partitionsCreated = 0;
  let partitionsDropped = 0;

  try {
    // ── Step 1: create future partitions ─────────────────────────────────
    const now = DateTime.utc();
    for (let monthOffset = 0; monthOffset <= MONTHS_AHEAD_TO_CREATE; monthOffset++) {
      const targetMonth = now.plus({ months: monthOffset }).startOf('month');
      const created = await ensurePartitionExists(db, targetMonth, logger, ctx);
      if (created) partitionsCreated++;
    }

    await retentionRepo.updateJobStatus(createJob.id, 'completed', 0n, partitionsCreated, 0, null, db);
    logger.info('partition-manager: create phase done', { ...ctx, partitionsCreated });

  } catch (err) {
    const msg = (err as Error).message;
    logger.error('partition-manager: create phase failed', { ...ctx, error: msg });
    await retentionRepo.updateJobStatus(createJob.id, 'failed', 0n, partitionsCreated, 0, msg, db);
    throw err;
  }

  // ── Step 2: drop phase — separate job record ──────────────────────────
  const dropJob = await retentionRepo.insertJob({ workspaceId: null, runType: 'partition_drop', cutoffDate: null });

  try {
    const cutoffs = await retentionRepo.getWorkspaceRetentionCutoffs(db);
    const now = DateTime.utc();

    if (cutoffs.length === 0) {
      logger.info('partition-manager: no active workspaces; skipping drop phase', ctx);
    } else {
      const maxRetentionMonths = Math.max(...cutoffs.map(c => c.retention_months));
      // A partition is safe to drop when its END date is before:
      // now - maxRetentionMonths - buffer
      const safeCutoff = now
        .minus({ months: maxRetentionMonths + PARTITION_DROP_BUFFER_MOS })
        .startOf('month');

      logger.info(`partition-manager: safe cutoff = ${safeCutoff.toISODate()} (maxRetention=${maxRetentionMonths}mo)`, ctx);

      const existingPartitions = await rawEventsRepo.listPartitions(db);

      for (const p of existingPartitions) {
        const partitionMonth = parsePartitionMonth(p.partition_name);
        if (!partitionMonth) continue;

        // Partition covers [partitionMonth, partitionMonth+1)
        const partitionEnd = partitionMonth.plus({ months: 1 }).startOf('month');

        if (partitionEnd <= safeCutoff) {
          await dropPartition(db, p.partition_name, logger, ctx);
          partitionsDropped++;
        }
      }
    }

    await retentionRepo.updateJobStatus(dropJob.id, 'completed', 0n, 0, partitionsDropped, null, db);
    logger.info('partition-manager completed', { ...ctx, partitionsCreated, partitionsDropped });

  } catch (err) {
    const msg = (err as Error).message;
    logger.error('partition-manager: drop phase failed', { ...ctx, error: msg });
    await retentionRepo.updateJobStatus(dropJob.id, 'failed', 0n, 0, partitionsDropped, msg, db);
    throw err;
  }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Creates the monthly partition if it does not exist. Returns true if created. */
async function ensurePartitionExists(
  db:     DatabaseClient,
  month:  DateTime,
  logger: PartitionManagerDeps['logger'],
  ctx:    object,
): Promise<boolean> {
  const partitionName = `${PARTITION_PREFIX}${month.toFormat('yyyy_MM')}`;
  const fromTs        = month.toISO()!;
  const toTs          = month.plus({ months: 1 }).startOf('month').toISO()!;

  // Dynamic DDL — justified: table name is constructed from a fixed prefix + computed date.
  // No user input is involved. (Rules §5.1.1 documented DDL exception)
  const sql = `
    CREATE TABLE IF NOT EXISTS ${partitionName}
    PARTITION OF raw_events
    FOR VALUES FROM ('${fromTs}'::timestamptz) TO ('${toTs}'::timestamptz)
  `;

  const before = await db.query<{ exists: boolean }>(
    `SELECT to_regclass($1) IS NOT NULL AS exists`,
    [partitionName],
  );
  const alreadyExisted = before.rows[0]?.exists ?? false;

  await db.query(sql, []);

  if (!alreadyExisted) {
    logger.info(`partition-manager: created ${partitionName}`, ctx);
    return true;
  }
  return false;
}

/** Drops an expired monthly partition. */
async function dropPartition(
  db:            DatabaseClient,
  partitionName: string,
  logger:        PartitionManagerDeps['logger'],
  ctx:           object,
): Promise<void> {
  // Safety check: name must match expected pattern before any DROP
  if (!/^raw_events_\d{4}_\d{2}$/.test(partitionName)) {
    logger.warn(`partition-manager: skipping suspicious partition name: ${partitionName}`, ctx);
    return;
  }

  // Dynamic DDL — name validated by regex above; no user input (Rules §5.1.1 DDL exception)
  await db.query(`DROP TABLE IF EXISTS ${partitionName}`, []);
  logger.info(`partition-manager: dropped ${partitionName}`, ctx);
}

/** Parses "raw_events_2024_03" → DateTime(2024-03-01 UTC) or null. */
function parsePartitionMonth(name: string): DateTime | null {
  const match = name.match(/^raw_events_(\d{4})_(\d{2})$/);
  if (!match) return null;
  return DateTime.utc(parseInt(match[1]!), parseInt(match[2]!), 1);
}

// ---------------------------------------------------------------------------
// BullMQ job registration helper
// ---------------------------------------------------------------------------

export function getPartitionManagerJobConfig(): {
  name: string;
  data: Record<string, never>;
  opts: { repeat: { pattern: string }; jobId: string; removeOnComplete: number; removeOnFail: number };
} {
  return {
    name: 'maintenance.manage_partitions',
    data: {},
    opts: {
      repeat:           { pattern: '0 2 * * *' }, // 02:00 UTC daily
      jobId:            'partition-manager-daily',
      removeOnComplete: 14,
      removeOnFail:     30,
    },
  };
}
