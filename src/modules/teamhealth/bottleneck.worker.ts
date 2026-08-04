/**
 * bottleneck.worker.ts — Module 15.3 Bottleneck Detection BullMQ worker.
 *
 * Job name: teamhealth.bottleneck.scan
 *
 * Scheduling strategy (mirrors project-anomaly.worker.ts):
 *   - One delayed job per workspace, not a single global cron.
 *   - Fires at 01:00 in the workspace's IANA timezone (PRD §15.3).
 *   - On completion re-schedules itself for next day's 01:00.
 *   - Safe on restart: stable jobId prevents double-scheduling.
 *
 * Error handling:
 *   - BullMQ retries 3× with exponential backoff on unhandled throw.
 *   - Partial-failure within scan() is caught per-check inside BottleneckService
 *     so one failing check does not abort the others.
 *
 * Rules §12.6 — all data access goes through BottleneckService.
 * Rules §12.8 — jobId = `bottleneck-scan:${workspaceId}`.
 * Rules §12.9 — Luxon for timezone arithmetic; never hardcoded UTC offsets.
 */

import { DateTime } from 'luxon';
import type { Job, Queue } from 'bullmq';
import type { BottleneckService } from './bottleneck.service.js';
import type { WorkspaceId }       from '../../shared/types/branded.js';

// ---------------------------------------------------------------------------
// Job data
// ---------------------------------------------------------------------------

export interface BottleneckScanJobData {
  workspaceId:       string;
  workspaceTimezone: string;
  correlationId?:    string;
}

// ---------------------------------------------------------------------------
// Worker dependencies
// ---------------------------------------------------------------------------

export interface BottleneckWorkerDeps {
  bottleneckService: BottleneckService;
  queue: Queue<BottleneckScanJobData>;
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
 * Runs the three bottleneck checks for one workspace, then re-schedules
 * itself for the next day at 01:00 workspace-local time.
 */
export async function handleBottleneckScan(
  job:  Job<BottleneckScanJobData>,
  deps: BottleneckWorkerDeps,
): Promise<void> {
  const { workspaceId, workspaceTimezone, correlationId } = job.data;
  const ctx = { workspaceId, correlationId, jobId: job.id };

  deps.logger.info('teamhealth.bottleneck.scan: started', ctx);

  const result = await deps.bottleneckService.scan(workspaceId as WorkspaceId, correlationId);

  deps.logger.info('teamhealth.bottleneck.scan: completed', { ...ctx, ...result });

  // Re-schedule for tomorrow 01:00 workspace-local time.
  const nextFireAt = computeNextBottleneckScanAt(workspaceTimezone);
  const delayMs    = Math.max(0, nextFireAt.toMillis() - Date.now());

  await deps.queue.add(
    'teamhealth.bottleneck.scan',
    { workspaceId, workspaceTimezone, correlationId },
    {
      jobId: `bottleneck-scan:${workspaceId}`,
      delay: delayMs,
    },
  );

  deps.logger.info('teamhealth.bottleneck.scan: re-scheduled', {
    ...ctx,
    nextFireAt: nextFireAt.toISO(),
    delayMs,
  });
}

// ---------------------------------------------------------------------------
// Bootstrap
// ---------------------------------------------------------------------------

/**
 * Enqueues the initial scan job for a workspace. The stable jobId
 * `bottleneck-scan:<workspaceId>` ensures at-most-one pending job per
 * workspace regardless of how many times this is called (Rules §12.8).
 */
export async function scheduleBottleneckScan(
  queue:             Queue<BottleneckScanJobData>,
  workspaceId:       WorkspaceId,
  workspaceTimezone: string,
): Promise<void> {
  const nextFireAt = computeNextBottleneckScanAt(workspaceTimezone);
  const delayMs    = Math.max(0, nextFireAt.toMillis() - Date.now());

  await queue.add(
    'teamhealth.bottleneck.scan',
    { workspaceId, workspaceTimezone },
    {
      jobId:    `bottleneck-scan:${workspaceId}`,
      delay:    delayMs,
      attempts: 3,
      backoff:  { type: 'exponential', delay: 10_000 },
    },
  );
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Returns the next 01:00 in the given IANA timezone as UTC.
 * If it's before 01:00 today in that timezone, returns today's 01:00.
 * Otherwise returns tomorrow's 01:00.
 *
 * @example
 * computeNextBottleneckScanAt('America/Chicago')
 * // → next 01:00 CST expressed as UTC
 */
export function computeNextBottleneckScanAt(workspaceTimezone: string): DateTime {
  const now       = DateTime.now().setZone(workspaceTimezone);
  let candidate   = now.startOf('day').set({ hour: 1, minute: 0, second: 0, millisecond: 0 });
  if (candidate <= now) {
    candidate = candidate.plus({ days: 1 });
  }
  return candidate.toUTC();
}
