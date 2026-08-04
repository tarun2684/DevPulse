/**
 * session-cleanup.worker.ts — Module 14.4 Session Cleanup BullMQ worker.
 *
 * Job name: 'auth.session_cleanup'
 * Schedule: daily repeatable job (configured at startup in the job registry)
 *
 * What it does:
 *   Deletes session rows that are BOTH:
 *     - revoked (revoked_at IS NOT NULL)
 *     - expired for more than 30 days (expires_at < now() - 30 days)
 *
 *   Non-revoked expired sessions are left for 30 days after expiry so they
 *   appear in forensic queries (e.g. "which devices were active last month").
 *   After 30 days they have no security or UX value.
 *
 * Rules §12.3 — handlers are idempotent; replaying deletes the same stale rows.
 * Rules §12.4 — job completes in well under 30 s on production data volumes.
 * Rules §12.5 — correlation ID propagated from job data; logs start/end/count.
 */

import type { Job }                 from 'bullmq';
import type { SessionsRepository }  from './sessions.repository.js';

export interface SessionCleanupJobData {
  correlationId: string;
}

export async function handleSessionCleanup(
  job:          Job<SessionCleanupJobData>,
  sessionsRepo: SessionsRepository,
): Promise<void> {
  const { correlationId } = job.data;

  // pino-style structured log — in production wire this to the shared logger
  const log = (msg: string, extra?: Record<string, unknown>) =>
    process.stdout.write(
      JSON.stringify({ level: 'info', correlationId, job: job.name, msg, ...extra }) + '\n',
    );

  log('session_cleanup.start');

  const deleted = await sessionsRepo.deleteStale();

  log('session_cleanup.complete', { deleted });
}
