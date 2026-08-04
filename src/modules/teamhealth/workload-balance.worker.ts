/**
 * workload-balance.worker.ts — Module 15.4 Workload Balance Insights.
 *
 * BullMQ job: teamhealth.workload.assess
 *
 * Fires Monday 00:30 workspace-local time (after the three earlier jobs):
 *   00:15 — teamhealth.pulse.compute     (Module 15.1)
 *   00:20 — teamhealth.collab.trigger    (Module 15.2)
 *   01:00 — teamhealth.bottleneck.scan   (Module 15.3)
 *   00:30 — teamhealth.workload.assess   (Module 15.4 — THIS WORKER)
 *
 * 00:30 runs before 15.3's 01:00, but the workload assessment reads from
 * team_aggregates and project_aggregates — pre-computed tables that do not
 * depend on 15.3's anomaly writes. The ordering is therefore acceptable.
 *
 * Self-rescheduling pattern (Rules §12.8): stable jobId
 * `workload-assess:<workspaceId>` prevents double-scheduling on redeploy.
 *
 * Rules §12.9 — Luxon for timezone; no hardcoded UTC offsets.
 * Rules §12.6 — all data access via WorkloadBalanceService.
 */

import { DateTime } from 'luxon';
import type { Job, Queue } from 'bullmq';
import type { WorkloadBalanceService } from './workload-balance.service.js';
import type { WorkspaceId }            from '../../shared/types/branded.js';

// ---------------------------------------------------------------------------
// Job data types
// ---------------------------------------------------------------------------

export interface WorkloadAssessJobData {
  workspaceId:       string;
  workspaceTimezone: string;
  correlationId?:    string;
}

// ---------------------------------------------------------------------------
// Worker dependencies
// ---------------------------------------------------------------------------

export interface WorkloadWorkerDeps {
  workloadService: WorkloadBalanceService;
  queue:           Queue<WorkloadAssessJobData>;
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
 * BullMQ handler for teamhealth.workload.assess.
 *
 * @example
 * // Registered in worker bootstrap:
 * worker.on('active', (job) => handleWorkloadAssess(job, deps));
 */
export async function handleWorkloadAssess(
  job:  Job<WorkloadAssessJobData>,
  deps: WorkloadWorkerDeps,
): Promise<void> {
  const { workspaceId, workspaceTimezone, correlationId } = job.data;
  const ctx = { workspaceId, correlationId, jobId: job.id };

  deps.logger.info('teamhealth.workload.assess: started', ctx);

  // periodStart = last Monday in the workspace timezone
  const periodStart = DateTime.now()
    .setZone(workspaceTimezone)
    .startOf('week')
    .minus({ weeks: 1 })
    .toISODate()!;

  const result = await deps.workloadService.assess(
    workspaceId as WorkspaceId,
    periodStart,
  );

  deps.logger.info('teamhealth.workload.assess: completed', { ...ctx, periodStart, result: result.status });

  // Re-schedule for next Monday 00:30 workspace-tz.
  const nextFireAt = computeNextWorkloadAt(workspaceTimezone);
  const delayMs    = Math.max(0, nextFireAt.toMillis() - Date.now());

  await deps.queue.add(
    'teamhealth.workload.assess',
    { workspaceId, workspaceTimezone, correlationId },
    {
      jobId: `workload-assess:${workspaceId}`,
      delay: delayMs,
    },
  );

  deps.logger.info('teamhealth.workload.assess: re-scheduled', {
    ...ctx, nextFireAt: nextFireAt.toISO(), delayMs,
  });
}

// ---------------------------------------------------------------------------
// Bootstrap
// ---------------------------------------------------------------------------

/**
 * Enqueues the initial trigger job for a workspace.
 * Stable jobId `workload-assess:<workspaceId>` prevents double-scheduling
 * on deploy (Rules §12.8).
 *
 * @example
 * await scheduleWorkloadAssess(queue, workspaceId, 'Europe/London');
 */
export async function scheduleWorkloadAssess(
  queue:             Queue<WorkloadAssessJobData>,
  workspaceId:       WorkspaceId,
  workspaceTimezone: string,
): Promise<void> {
  const nextFireAt = computeNextWorkloadAt(workspaceTimezone);
  const delayMs    = Math.max(0, nextFireAt.toMillis() - Date.now());

  await queue.add(
    'teamhealth.workload.assess',
    { workspaceId, workspaceTimezone },
    {
      jobId: `workload-assess:${workspaceId}`,
      delay: delayMs,
    },
  );
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Returns the next Monday 00:30 in the given IANA timezone as UTC.
 * 00:30 runs after the pulse job (00:15) and the collab trigger (00:20),
 * and before the bottleneck scan (01:00).
 *
 * @example
 * computeNextWorkloadAt('Asia/Tokyo') // → 2026-07-20T15:30:00Z
 */
export function computeNextWorkloadAt(workspaceTimezone: string): DateTime {
  const now     = DateTime.now().setZone(workspaceTimezone);
  let candidate = now.startOf('week').set({ hour: 0, minute: 30, second: 0, millisecond: 0 });
  if (candidate <= now) {
    candidate = candidate.plus({ weeks: 1 });
  }
  return candidate.toUTC();
}
