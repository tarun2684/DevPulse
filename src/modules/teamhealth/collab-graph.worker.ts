/**
 * collab-graph.worker.ts — Module 15.2 Collaboration Graph BullMQ worker.
 *
 * Job name: teamhealth.collab.compute
 *
 * Scheduling: one delayed job per workspace, self-rescheduling.
 *   Fires at 00:20 workspace-local time every Monday (5 minutes after
 *   teamhealth.pulse.compute at 00:15 — gives the pulse job time to
 *   complete before the graph job reads from the same pr_reviews data).
 *
 * Safe on restart: stable jobId `collab-trigger:<workspaceId>` prevents
 * double-scheduling (Rules §12.8).
 *
 * Two job types (mirrors team-pulse.worker.ts pattern):
 *   teamhealth.collab.trigger  — scheduler envelope; fires Monday 00:20
 *     workspace-tz, enqueues compute job, re-schedules itself.
 *   teamhealth.collab.compute  — runs CollabGraphService.computeAndStoreEdges
 *     for the completed prior week.  Idempotent.  Retries 3×.
 *
 * Rules §12.9 — Luxon for timezone; no hardcoded UTC offsets.
 * Rules §12.6 — all data access via CollabGraphService.
 */

import { DateTime } from 'luxon';
import type { Job, Queue } from 'bullmq';
import type { CollabGraphService }  from './collab-graph.service.js';
import type { WorkspaceId }         from '../../shared/types/branded.js';

// ---------------------------------------------------------------------------
// Job data types
// ---------------------------------------------------------------------------

export interface CollabTriggerJobData {
  workspaceId:       string;
  workspaceTimezone: string;
  correlationId?:    string;
}

export interface CollabComputeJobData {
  workspaceId:       string;
  workspaceTimezone: string;
  /** Monday of the ISO week to compute, workspace-local 'YYYY-MM-DD'. */
  periodStart:       string;
  correlationId?:    string;
}

// ---------------------------------------------------------------------------
// Worker dependencies
// ---------------------------------------------------------------------------

export interface CollabWorkerDeps {
  collabService: CollabGraphService;
  queue: Queue<CollabTriggerJobData | CollabComputeJobData>;
  logger: {
    info:  (m: string, ctx?: object) => void;
    warn:  (m: string, ctx?: object) => void;
    error: (m: string, ctx?: object) => void;
  };
}

// ---------------------------------------------------------------------------
// Handler — teamhealth.collab.trigger
// ---------------------------------------------------------------------------

export async function handleCollabTrigger(
  job:  Job<CollabTriggerJobData>,
  deps: CollabWorkerDeps,
): Promise<void> {
  const { workspaceId, workspaceTimezone, correlationId } = job.data;
  const ctx = { workspaceId, correlationId, jobId: job.id };

  deps.logger.info('teamhealth.collab.trigger: fired', ctx);

  const now         = DateTime.now().setZone(workspaceTimezone);
  const periodStart = now.startOf('week').minus({ weeks: 1 }).toISODate()!;
  const computeJobId = `collab-compute:${workspaceId}:${periodStart}`;

  await deps.queue.add(
    'teamhealth.collab.compute',
    { workspaceId, workspaceTimezone, periodStart, correlationId },
    {
      jobId:    computeJobId,
      attempts: 3,
      backoff:  { type: 'exponential', delay: 10_000 },
    },
  );

  deps.logger.info('teamhealth.collab.trigger: compute job enqueued', {
    ...ctx, periodStart, computeJobId,
  });

  // Re-schedule trigger for next Monday 00:20 workspace-tz.
  const nextFireAt = computeNextCollabAt(workspaceTimezone);
  const delayMs    = Math.max(0, nextFireAt.toMillis() - Date.now());

  await deps.queue.add(
    'teamhealth.collab.trigger',
    { workspaceId, workspaceTimezone, correlationId },
    {
      jobId: `collab-trigger:${workspaceId}`,
      delay: Math.max(0, delayMs),
    },
  );

  deps.logger.info('teamhealth.collab.trigger: re-scheduled', {
    ...ctx, nextFireAt: nextFireAt.toISO(), delayMs,
  });
}

// ---------------------------------------------------------------------------
// Handler — teamhealth.collab.compute
// ---------------------------------------------------------------------------

export async function handleCollabCompute(
  job:  Job<CollabComputeJobData>,
  deps: CollabWorkerDeps,
): Promise<void> {
  const { workspaceId, periodStart, correlationId } = job.data;
  const ctx = { workspaceId, periodStart, correlationId, jobId: job.id };

  deps.logger.info('teamhealth.collab.compute: started', ctx);

  const edgeCount = await deps.collabService.computeAndStoreEdges(
    workspaceId as WorkspaceId,
    periodStart,
  );

  deps.logger.info('teamhealth.collab.compute: completed', { ...ctx, edgeCount });
}

// ---------------------------------------------------------------------------
// Dispatcher
// ---------------------------------------------------------------------------

export async function dispatchCollabJob(
  job:  Job<CollabTriggerJobData | CollabComputeJobData>,
  deps: CollabWorkerDeps,
): Promise<void> {
  switch (job.name) {
    case 'teamhealth.collab.trigger':
      return handleCollabTrigger(job as Job<CollabTriggerJobData>, deps);
    case 'teamhealth.collab.compute':
      return handleCollabCompute(job as Job<CollabComputeJobData>, deps);
    default:
      deps.logger.warn('teamhealth.collab.worker: unknown job name', {
        name: job.name, jobId: job.id,
      });
  }
}

// ---------------------------------------------------------------------------
// Bootstrap
// ---------------------------------------------------------------------------

/**
 * Enqueues the initial trigger job for a workspace.
 * Stable jobId prevents double-scheduling on deploy (Rules §12.8).
 *
 * @example
 * await scheduleCollabTrigger(queue, workspaceId, 'Europe/London');
 */
export async function scheduleCollabTrigger(
  queue:             Queue<CollabTriggerJobData | CollabComputeJobData>,
  workspaceId:       WorkspaceId,
  workspaceTimezone: string,
): Promise<void> {
  const nextFireAt = computeNextCollabAt(workspaceTimezone);
  const delayMs    = Math.max(0, nextFireAt.toMillis() - Date.now());

  await queue.add(
    'teamhealth.collab.trigger',
    { workspaceId, workspaceTimezone },
    {
      jobId: `collab-trigger:${workspaceId}`,
      delay: delayMs,
    },
  );
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Returns the next Monday 00:20 in the given IANA timezone as UTC.
 * Fires 5 minutes after the pulse trigger (00:15) so pulse data is available.
 *
 * @example
 * computeNextCollabAt('Asia/Tokyo') // → 2026-07-20T15:20:00Z
 */
export function computeNextCollabAt(workspaceTimezone: string): DateTime {
  const now       = DateTime.now().setZone(workspaceTimezone);
  let candidate   = now.startOf('week').set({ hour: 0, minute: 20, second: 0, millisecond: 0 });
  if (candidate <= now) {
    candidate = candidate.plus({ weeks: 1 });
  }
  return candidate.toUTC();
}
