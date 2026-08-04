/**
 * 2fa-grace-reminder.worker.ts — BullMQ worker for Module 14.3.
 *
 * Queue:    auth
 * Job name: auth.2fa_grace_reminder
 * Schedule: daily (registered at app startup via BullMQ repeatable job)
 *
 * What it does:
 *   1. Finds all users with totp_grace_ends_at IS NOT NULL AND totp_secret_enc IS NULL.
 *   2. Sends a Module 10 reminder notification to each.
 *   3. For users whose grace period has EXPIRED (totp_grace_ends_at < now()),
 *      sets totp_grace_ends_at to NULL (grace consumed; next login forces setup).
 *
 * Note on enforcement at login:
 *   The auth.service.ts login() function checks whether the user has an expired
 *   grace period and no totp_secret_enc — if so, it returns a 2FA setup prompt
 *   instead of issuing a session.
 */

import { Worker, type Job }        from 'bullmq';
import type { DatabaseClient }     from '../../shared/db/types.js';
import type { NotificationEnqueuer } from '../../modules/notifications/enqueuer.js';
import type { UserId }             from '../../shared/types/branded.js';

interface GraceUserRow {
  id:               UserId;
  email:            string;
  totp_grace_ends_at: Date;
}

export function createTwoFaGraceReminderWorker(
  db:               DatabaseClient,
  notifier:         NotificationEnqueuer,
  connection:       import('ioredis').RedisOptions,
): Worker {
  return new Worker(
    'auth',
    async (_job: Job) => {
      await runGraceReminder(db, notifier);
    },
    {
      connection,
      concurrency: 1,
    },
  );
}

async function runGraceReminder(
  db:      DatabaseClient,
  notifier: NotificationEnqueuer,
): Promise<void> {
  const now = new Date();

  // Fetch all users still in grace period (with or without expiry)
  const { rows } = await db.query<GraceUserRow>(
    `SELECT id, email, totp_grace_ends_at
     FROM users
     WHERE totp_grace_ends_at IS NOT NULL
       AND totp_secret_enc     IS NULL`,
  );

  const expired:   GraceUserRow[] = [];
  const reminding: GraceUserRow[] = [];

  for (const user of rows) {
    if (user.totp_grace_ends_at <= now) {
      expired.push(user);
    } else {
      reminding.push(user);
    }
  }

  // Send reminders (post-TX — no DB write needed for notification only)
  for (const user of reminding) {
    await notifier.enqueue({
      type:      'two_fa_grace_reminder',
      userId:    user.id,
      metadata:  { grace_ends_at: user.totp_grace_ends_at.toISOString() },
    });
  }

  // Clear expired grace periods — user will be forced to setup 2FA at next login
  if (expired.length > 0) {
    const expiredIds = expired.map(u => u.id);
    await db.query(
      `UPDATE users
       SET totp_grace_ends_at = NULL,
           updated_at         = now()
       WHERE id = ANY($1::uuid[])`,
      [expiredIds],
    );
  }
}
