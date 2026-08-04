/**
 * gdpr-deletion.worker.ts — BullMQ worker for GDPR Art.17 right to erasure.
 *
 * Queue:    gdpr
 * Job name: gdpr.deletion
 * Enqueued: immediately after POST /me/gdpr/deletion-request commits.
 *
 * Anonymisation pattern (PRD §14.6):
 *   "Purges attributable data within 30 days.
 *    Aggregates without attribution are retained."
 *
 * Execution steps (per spec):
 *   1. Mark memberships.status='deleted' (keep row — FK still referenced).
 *   2. NULL author/reviewer/commenter membership_id on commits, PRs, reviews,
 *      comments — data remains; attribution removed.
 *   3. Hard-delete: personal_goals, flag_notes, kudos (giver + target),
 *      skill_profiles, insights (subject=developer, subject_id=membership_ids),
 *      anomaly_events (same), nl_query_history, notifications, push_tokens,
 *      sessions, password_history, totp_recovery_codes, magic_links for user.
 *   4. Hard-delete git_identities for user's memberships.
 *   5. Hard-delete dev_daily_aggregates, dev_weekly_aggregates,
 *      commit_context_scores for the user's memberships.
 *   6. Retain project_aggregates + team_aggregates (anonymous by design).
 *   7. Anonymise audit_log rows: actor_user_id → sentinel UUID, redact PII
 *      fields from metadata JSONB.
 *   8. Anonymise users row: full_name='Deleted User', email=NULL,
 *      password_hash=NULL, sso_provider=NULL, totp_secret_enc=NULL.
 *      Do NOT delete the users row (FK integrity).
 *   9. Update gdpr_requests: status='complete', completed_at.
 *  10. Write audit log 'gdpr.deletion_completed' (actor=sentinel).
 *
 * Rules:
 *   §5.4.3  — No external I/O inside DB transactions (audit write IN tx).
 *   §4.7.1  — Audit in same TX as status update.
 *   §12.3   — Idempotent: re-running after partial failure is safe.
 *             Each step uses IF EXISTS / WHERE NOT NULL / ON CONFLICT DO NOTHING.
 *   §12.7   — 3 retries with exponential backoff; exhausted → DLQ + on-call.
 */

import { Worker, type Job }          from 'bullmq';
import type { DatabaseClient }       from '../../shared/db/types.js';
import type { GdprRepository }       from '../../modules/gdpr/gdpr.repository.js';
import type { AuditRepository }      from '../../modules/audit/audit.repository.js';

/** Sentinel UUID representing anonymised actors in the audit log. */
const DELETED_USER_SENTINEL = '00000000-0000-0000-0000-000000000000';

export interface GdprDeletionJobData {
  requestId: string;
}

export function createGdprDeletionWorker(
  db:         DatabaseClient,
  gdprRepo:   GdprRepository,
  auditRepo:  AuditRepository,
  connection: import('ioredis').RedisOptions,
): Worker {
  return new Worker<GdprDeletionJobData>(
    'gdpr',
    async (job: Job<GdprDeletionJobData>) => {
      const { requestId } = job.data;
      await runDeletion(requestId, db, gdprRepo, auditRepo);
    },
    {
      connection,
      concurrency: 1, // deletion is destructive — serialise to avoid races
    },
  );
}

async function runDeletion(
  requestId: string,
  db:        DatabaseClient,
  gdprRepo:  GdprRepository,
  auditRepo: AuditRepository,
): Promise<void> {
  // Fetch the request (idempotency: skip if already complete)
  const { rows: reqRows } = await db.query<{
    id: string; user_id: string | null; status: string;
  }>(
    `SELECT id, user_id, status FROM gdpr_requests WHERE id = $1::uuid`,
    [requestId],
  );
  const req = reqRows[0];
  if (!req || req.status === 'complete') return;

  const userId = req.user_id;
  if (!userId) {
    // user_id already nulled — means we've been here before and completed partially
    await gdprRepo.markComplete(requestId, null, db);
    return;
  }

  await gdprRepo.markRunning(requestId, db);

  try {
    // Gather membership IDs upfront (needed for per-membership deletions)
    const { rows: membershipRows } = await db.query<{ id: string }>(
      `SELECT id FROM memberships WHERE user_id = $1::uuid`,
      [userId],
    );
    const membershipIds = membershipRows.map(r => r.id);

    // ── Execute in one transaction per spec ────────────────────────────────
    await db.query('BEGIN');
    try {

      // Step 1 — mark memberships deleted
      await db.query(
        `UPDATE memberships SET status = 'deleted' WHERE user_id = $1::uuid`,
        [userId],
      );

      // Step 2 — remove attribution from commits, PRs, reviews, comments
      if (membershipIds.length > 0) {
        await db.query(
          `UPDATE commits
           SET author_membership_id = NULL
           WHERE author_membership_id = ANY($1::uuid[])`,
          [membershipIds],
        );
        await db.query(
          `UPDATE pull_requests
           SET author_membership_id = NULL
           WHERE author_membership_id = ANY($1::uuid[])`,
          [membershipIds],
        );
        await db.query(
          `UPDATE pr_reviews
           SET reviewer_membership_id = NULL
           WHERE reviewer_membership_id = ANY($1::uuid[])`,
          [membershipIds],
        );
        await db.query(
          `UPDATE pr_comments
           SET commenter_membership_id = NULL
           WHERE commenter_membership_id = ANY($1::uuid[])`,
          [membershipIds],
        );
      }

      // Step 3 — hard-delete personally attributable rows
      await db.query(`DELETE FROM personal_goals       WHERE user_id = $1::uuid`, [userId]);
      await db.query(`DELETE FROM skill_profiles        WHERE user_id = $1::uuid`, [userId]);
      await db.query(`DELETE FROM notifications         WHERE user_id = $1::uuid`, [userId]);
      await db.query(`DELETE FROM sessions              WHERE user_id = $1::uuid`, [userId]);
      await db.query(`DELETE FROM password_history      WHERE user_id = $1::uuid`, [userId]);
      await db.query(`DELETE FROM totp_recovery_codes   WHERE user_id = $1::uuid`, [userId]);
      await db.query(`DELETE FROM magic_links           WHERE user_id = $1::uuid`, [userId]);
      await db.query(`DELETE FROM password_reset_tokens WHERE user_id = $1::uuid`, [userId]);
      await db.query(`DELETE FROM push_tokens           WHERE user_id = $1::uuid`, [userId]);

      if (membershipIds.length > 0) {
        await db.query(
          `DELETE FROM flag_notes WHERE membership_id = ANY($1::uuid[])`,
          [membershipIds],
        );
        await db.query(
          `DELETE FROM kudos
           WHERE giver_membership_id  = ANY($1::uuid[])
              OR target_membership_id = ANY($1::uuid[])`,
          [membershipIds],
        );
        await db.query(
          `DELETE FROM insights
           WHERE subject_type = 'developer'
             AND subject_id = ANY($1::uuid[])`,
          [membershipIds],
        );
        await db.query(
          `DELETE FROM anomaly_events
           WHERE subject_type = 'developer'
             AND subject_id = ANY($1::uuid[])`,
          [membershipIds],
        );
        await db.query(
          `DELETE FROM nl_query_history
           WHERE manager_membership_id = ANY($1::uuid[])`,
          [membershipIds],
        );

        // Step 4 — git identities
        await db.query(
          `DELETE FROM git_identities WHERE membership_id = ANY($1::uuid[])`,
          [membershipIds],
        );

        // Step 5 — individually attributable aggregates (hard-delete per spec)
        await db.query(
          `DELETE FROM dev_daily_aggregates
           WHERE membership_id = ANY($1::uuid[])`,
          [membershipIds],
        );
        await db.query(
          `DELETE FROM dev_weekly_aggregates
           WHERE membership_id = ANY($1::uuid[])`,
          [membershipIds],
        );
        await db.query(
          `DELETE FROM commit_context_scores
           WHERE membership_id = ANY($1::uuid[])`,
          [membershipIds],
        );
      }

      // Step 7 — anonymise audit_log entries for this user
      // Replace actor_user_id with sentinel; redact full_name/email from metadata
      await db.query(
        `UPDATE audit_log
         SET actor_user_id = $2::uuid,
             metadata      = metadata
               - 'full_name'
               - 'email'
               - 'actor_email'
               - 'actor_name'
         WHERE actor_user_id = $1::uuid`,
        [userId, DELETED_USER_SENTINEL],
      );

      // Step 8 — anonymise the users row (do NOT delete)
      await db.query(
        `UPDATE users
         SET full_name       = 'Deleted User',
             email           = NULL,
             password_hash   = NULL,
             sso_provider    = NULL,
             totp_secret_enc = NULL,
             totp_pending_enc         = NULL,
             totp_pending_expires_at  = NULL,
             totp_grace_ends_at       = NULL,
             updated_at      = now()
         WHERE id = $1::uuid`,
        [userId],
      );

      // Step 9 — mark request complete + Step 10 — audit (same TX)
      await gdprRepo.markComplete(requestId, null, db);

      await auditRepo.insert(
        {
          workspaceId:  null,
          actorUserId:  DELETED_USER_SENTINEL as unknown as import('../../shared/types/branded.js').UserId,
          actionType:   'gdpr.deletion_completed',
          targetType:   'gdpr_request',
          targetId:     requestId,
          priorState:   { status: 'running' },
          newState:     { status: 'complete' },
          metadata:     {
            memberships_affected:   membershipIds.length,
            completed_at:           new Date().toISOString(),
          },
        },
        db,
      );

      await db.query('COMMIT');

    } catch (err) {
      await db.query('ROLLBACK');
      throw err;
    }

    // No post-TX notification: user no longer has login/email per spec.

  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);

    await db.query('BEGIN');
    try {
      await gdprRepo.markFailed(requestId, message, db);
      await db.query('COMMIT');
    } catch {
      await db.query('ROLLBACK');
    }

    throw err; // rethrow so BullMQ retries / DLQ
  }
}
