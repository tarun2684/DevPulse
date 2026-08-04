/**
 * team-pulse.worker.ts — BullMQ repeatable job for Module 15.1.
 *
 * Job name: teamhealth.pulse.compute
 *
 * Scheduling strategy (matches existing anomaly / reports worker pattern):
 *   - One delayed job per workspace, not a single global cron.
 *   - Each run computes next Monday 00:15 in the workspace's IANA timezone
 *     via computeNextPulseAt() so DST transitions are always correct
 *     (Rules §12.9 — never hardcode UTC offsets).
 *   - On completion the handler re-enqueues itself for next week.
 *   - Safe on container restarts: if the job is already queued for a future
 *     time the scheduler detects the duplicate via jobId and skips.
 *
 * Two job types:
 *   teamhealth.pulse.trigger  — one-per-workspace scheduler envelope; fires
 *     at 00:15 on Monday workspace-local time and enqueues the compute job.
 *   teamhealth.pulse.compute  — actually computes + persists one snapshot for
 *     the completed prior week (Mon–Sun). Idempotent (UPSERT). Retries 3×
 *     with exponential backoff (Rules §12.7).
 *
 * Compute target: the ISO week that just completed (Mon–Sun).
 * If the trigger fires Monday 00:15 WS-local, the completed week is
 * the prior Mon–Sun.  periodStart = last Monday = triggerDate - 7 days.
 *
 * Error handling:
 *   - Missing team_aggregates for the target week: log warning, skip persist.
 *     The worker does NOT fail — missing data is expected for new workspaces.
 *   - DB or LLM errors: throw; BullMQ retries 3× then moves to DLQ.
 *   - All errors include correlationId and workspaceId for runbook tracing
 *     (Rules §12.5, §13.4).
 *
 * Rules §12.6 — handler does not read/write across module boundaries directly;
 *   all data access goes through TeamPulseService / TeamPulseRepository.
 * Rules §12.8 — deduplicated by jobId = `pulse:${workspaceId}:${periodStart}`.
 */

import { DateTime } from 'luxon';
import type { Job, Queue } from 'bullmq';
import type { TeamPulseService } from './team-pulse.service.js';
import type { WorkspaceId }      from '../../shared/types/branded.js';

// ---------------------------------------------------------------------------
// Job data interfaces
// ---------------------------------------------------------------------------

export interface PulseTriggerJobData {
  workspaceId:       string;
  workspaceTimezone: string;
  correlationId?:    string;
}

export interface PulseComputeJobData {
  workspaceId:       string;
  workspaceTimezone: string;
  /** Monday of the ISO week to compute, workspace-local 'YYYY-MM-DD'. */
  periodStart:       string;
  correlationId?:    string;
}

// ---------------------------------------------------------------------------
// Worker dependencies (injected — Rules §7.5, testable without BullMQ)
// ---------------------------------------------------------------------------

export interface TeamPulseWorkerDeps {
  pulseService: TeamPulseService;
  queue: Queue<PulseTriggerJobData | PulseComputeJobData>;
  logger: {
    info:  (m: string, ctx?: object) => void;
    warn:  (m: string, ctx?: object) => void;
    error: (m: string, ctx?: object) => void;
  };
}

// ---------------------------------------------------------------------------
// Handler — teamhealth.pulse.trigger
// ---------------------------------------------------------------------------

/**
 * Fires at 00:15 on Monday (workspace-local). Enqueues a compute job for the
 * just-completed week and re-schedules itself for next Monday.
 */
export async function handlePulseTrigger(
  job:  Job<PulseTriggerJobData>,
  deps: TeamPulseWorkerDeps,
): Promise<void> {
  const { workspaceId, workspaceTimezone, correlationId } = job.data;
  const ctx = { workspaceId, correlationId, jobId: job.id };

  deps.logger.info('teamhealth.pulse.trigger: fired', ctx);

  const now = DateTime.now().setZone(workspaceTimezone);

  // The completed week's Monday is 7 days before the current Monday.
  const periodStart = now.startOf('week').minus({ weeks: 1 }).toISODate()!;

  // Enqueue the compute job — deduplicated by jobId so replays are no-ops.
  const computeJobId = `pulse:${workspaceId}:${periodStart}`;
  await deps.queue.add(
    'teamhealth.pulse.compute',
    { workspaceId, workspaceTimezone, periodStart, correlationId },
    {
      jobId:   computeJobId,
      attempts: 3,
      backoff: { type: 'exponential', delay: 10_000 },
    },
  );

  deps.logger.info('teamhealth.pulse.trigger: compute job enqueued', {
    ...ctx,
    periodStart,
    computeJobId,
  });

  // Re-schedule trigger for next Monday 00:15 in the workspace timezone.
  const nextFireAt = computeNextPulseAt(workspaceTimezone);
  const delayMs    = nextFireAt.toMillis() - Date.now();

  await deps.queue.add(
    'teamhealth.pulse.trigger',
    { workspaceId, workspaceTimezone, correlationId },
    {
      // Stable jobId prevents double-enqueue on container restart.
      jobId: `pulse-trigger:${workspaceId}`,
      delay: Math.max(0, delayMs),
    },
  );

  deps.logger.info('teamhealth.pulse.trigger: re-scheduled', {
    ...ctx,
    nextFireAt: nextFireAt.toISO(),
    delayMs,
  });
}

// ---------------------------------------------------------------------------
// Handler — teamhealth.pulse.compute
// ---------------------------------------------------------------------------

/**
 * Computes and persists one team_pulse_snapshot for the given periodStart.
 * Idempotent — safe to replay (Rules §12.3).
 */
export async function handlePulseCompute(
  job:  Job<PulseComputeJobData>,
  deps: TeamPulseWorkerDeps,
): Promise<void> {
  const { workspaceId, workspaceTimezone, periodStart, correlationId } = job.data;
  const ctx = { workspaceId, periodStart, correlationId, jobId: job.id };

  deps.logger.info('teamhealth.pulse.compute: started', ctx);

  await deps.pulseService.computeSnapshot(
    workspaceId as WorkspaceId,
    periodStart,
    workspaceTimezone,
  );

  deps.logger.info('teamhealth.pulse.compute: completed', ctx);
}

// ---------------------------------------------------------------------------
// Dispatcher — routes job name to handler
// ---------------------------------------------------------------------------

export async function dispatchTeamPulseJob(
  job:  Job<PulseTriggerJobData | PulseComputeJobData>,
  deps: TeamPulseWorkerDeps,
): Promise<void> {
  switch (job.name) {
    case 'teamhealth.pulse.trigger':
      return handlePulseTrigger(job as Job<PulseTriggerJobData>, deps);
    case 'teamhealth.pulse.compute':
      return handlePulseCompute(job as Job<PulseComputeJobData>, deps);
    default:
      deps.logger.warn('teamhealth.pulse.worker: unknown job name', {
        name: job.name,
        jobId: job.id,
      });
  }
}

// ---------------------------------------------------------------------------
// Schedule bootstrap
// ---------------------------------------------------------------------------

/**
 * Enqueues the initial trigger job for a workspace if none is pending.
 * Called once during workspace setup (or on worker boot for all workspaces).
 * The stable jobId `pulse-trigger:<workspaceId>` ensures only one trigger
 * is ever queued per workspace regardless of how many times this is called
 * (Rules §12.8 — repeatable jobs are deduplicated).
 *
 * @example
 * await schedulePulseTrigger(queue, workspaceId, 'America/New_York');
 */
export async function schedulePulseTrigger(
  queue:             Queue<PulseTriggerJobData | PulseComputeJobData>,
  workspaceId:       WorkspaceId,
  workspaceTimezone: string,
): Promise<void> {
  const nextFireAt = computeNextPulseAt(workspaceTimezone);
  const delayMs    = Math.max(0, nextFireAt.toMillis() - Date.now());

  await queue.add(
    'teamhealth.pulse.trigger',
    { workspaceId, workspaceTimezone },
    {
      jobId: `pulse-trigger:${workspaceId}`,
      delay: delayMs,
    },
  );
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Returns the next Monday 00:15 in the given IANA timezone as a Luxon
 * DateTime in UTC.  If today IS Monday and it's before 00:15, returns
 * today's 00:15; otherwise returns next Monday's 00:15.
 *
 * @example
 * computeNextPulseAt('Europe/London') // → 2026-07-20T00:15:00+01:00 (UTC 23:15 prior day)
 */
export function computeNextPulseAt(workspaceTimezone: string): DateTime {
  const now     = DateTime.now().setZone(workspaceTimezone);
  // ISO weekday 1 = Monday
  let candidate = now.startOf('week').set({ hour: 0, minute: 15, second: 0, millisecond: 0 });
  if (candidate <= now) {
    candidate = candidate.plus({ weeks: 1 });
  }
  return candidate.toUTC();
}
