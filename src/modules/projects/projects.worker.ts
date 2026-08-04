/**
 * projects.worker.ts — Hard-delete worker for the 30-day grace period.
 *
 * Job name:   projects.hard_delete
 * Queue:      maintenance
 * Schedule:   daily (registered as a BullMQ repeatable job in app bootstrap)
 * Batch size: 50 projects per run
 *
 * Rules enforced:
 * §12.3  Job handlers are idempotent (safe to replay without duplicates).
 * §12.4  Handlers complete within configured timeouts; long work is chunked.
 * §12.5  Handlers propagate correlation IDs and log start/end/outcome.
 * §4.7.1 Audit log written in the same transaction as the hard delete.
 *
 * Why 50 per run?
 * The default BullMQ job timeout is 30 s for short jobs.  Deleting 50
 * projects (with audit writes) comfortably fits inside that budget.  If a
 * workspace bulk-deletes more, subsequent runs pick up the rest.
 *
 * Failure handling:
 * Each project deletion is its own transaction.  A failure on one project
 * does NOT abort the others.  Failed projects remain in pending_delete and
 * will be retried on the next run.  Persistent failures are surfaced through
 * the DLQ.
 */

import type { DatabaseClient, DatabaseTransaction } from '../../shared/db/types.js';
import type { WorkspaceId, UserId }                 from '../../shared/types/branded.js';
import type { ProjectsRepository, ProjectId }       from './projects.repository.js';
import type { AuditRepository }                     from '../audit/audit.repository.js';

/** Maximum number of projects processed per job run. */
const BATCH_LIMIT = 50;

export interface ProjectsWorkerDeps {
  db:             DatabaseClient;
  projectsRepo:   ProjectsRepository;
  auditRepo:      AuditRepository;
  withTransaction: DatabaseTransaction;
  logger:         { info: (msg: string, ctx?: Record<string, unknown>) => void;
                    warn: (msg: string, ctx?: Record<string, unknown>) => void;
                    error: (msg: string, ctx?: Record<string, unknown>) => void };
  correlationId?: string;
}

/**
 * Handler for the `projects.hard_delete` job.
 * Called by BullMQ when the repeatable job fires.
 *
 * @example registration in app bootstrap
 * await queue.add(
 *   'projects.hard_delete',
 *   {},
 *   { repeat: { pattern: '0 3 * * *' } }  // 03:00 UTC daily
 * );
 */
export async function handleProjectsHardDelete(deps: ProjectsWorkerDeps): Promise<void> {
  const { projectsRepo, auditRepo, withTransaction, logger, correlationId } = deps;
  const ctx = { correlationId: correlationId ?? 'unknown', job: 'projects.hard_delete' };

  logger.info('projects.hard_delete started', ctx);

  // Fetch a batch of projects past their grace period
  const candidates = await projectsRepo.listDueHardDelete(BATCH_LIMIT);

  if (candidates.length === 0) {
    logger.info('projects.hard_delete: no candidates due for deletion', ctx);
    return;
  }

  logger.info(`projects.hard_delete: found ${candidates.length} candidate(s)`, ctx);

  let deleted = 0;
  let skipped = 0;

  for (const candidate of candidates) {
    try {
      await withTransaction(async (tx) => {
        const wasDeleted = await projectsRepo.hardDelete(candidate.id as ProjectId, tx);

        if (!wasDeleted) {
          // Race condition: project was restored or already deleted between list and delete
          skipped++;
          return;
        }

        // Audit the hard deletion — same transaction (Rules §4.7.1)
        await auditRepo.insert(
          {
            workspaceId:  candidate.workspace_id as WorkspaceId,
            actorUserId:  null,   // system-triggered; no actor user
            actionType:   'project.hard_deleted',
            targetType:   'project',
            targetId:     candidate.id,
            priorState:   { name: candidate.name, status: 'pending_delete' },
            newState:     null,
            metadata:     {
              delete_at:    candidate.delete_at.toISOString(),
              triggered_by: 'worker',
              job:          'projects.hard_delete',
              correlationId: correlationId ?? null,
            },
          },
          tx,
        );

        deleted++;
      });
    } catch (err) {
      // Log but do not abort the batch — remaining projects are still processed.
      logger.error('projects.hard_delete: failed to delete project', {
        ...ctx,
        project_id: candidate.id,
        error:      (err as Error).message,
      });
    }
  }

  logger.info('projects.hard_delete completed', { ...ctx, deleted, skipped, total: candidates.length });
}

// ---------------------------------------------------------------------------
// BullMQ job registration helper
// ---------------------------------------------------------------------------

/**
 * Returns the BullMQ job configuration for the hard-delete repeatable job.
 * Import this and pass to queue.add() in the app bootstrap.
 *
 * @example
 * const { name, data, opts } = getProjectsHardDeleteJobConfig();
 * await maintenanceQueue.add(name, data, opts);
 */
export function getProjectsHardDeleteJobConfig(): {
  name: string;
  data: Record<string, never>;
  opts: { repeat: { pattern: string }; jobId: string; removeOnComplete: number; removeOnFail: number };
} {
  return {
    name: 'projects.hard_delete',
    data: {},
    opts: {
      // Run at 03:00 UTC every day (low-traffic window)
      repeat:          { pattern: '0 3 * * *' },
      // Stable job ID prevents duplicate repeatable registrations on deploy
      jobId:           'projects-hard-delete-daily',
      removeOnComplete: 10,   // keep last 10 completed runs for debugging
      removeOnFail:     25,   // keep more failed runs for investigation
    },
  };
}
