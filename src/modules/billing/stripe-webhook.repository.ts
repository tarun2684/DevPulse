/**
 * stripe-webhook.repository.ts — DB access for the stripe_webhook_events
 * idempotency table (Module 12.4). No business logic (Rules §7.8).
 *
 * Pattern:
 *   1. insertEvent() — ON CONFLICT DO NOTHING. If rowsInserted === 0, it is a
 *      replay; the handler must return 200 immediately.
 *   2. Business logic runs (in its own SERIALIZABLE transaction).
 *   3. markProcessed() — stamps processed_at. Called only on success.
 *   4. markError() — stores error text on handler failure. Stripe will retry
 *      because the endpoint returns 500. The idempotency row re-accepts the
 *      retry because processed_at is still NULL.
 *
 * Rules §5.1: all SQL in sql/billing/*.sql files.
 * Rules §8.5.2: webhook receivers idempotent on platform event ID.
 */

import { readFileSync }    from 'node:fs';
import { join, dirname }   from 'node:path';
import { fileURLToPath }   from 'node:url';
import type { DatabaseClient } from '../../shared/db/types.js';
import type { WorkspaceId }    from '../../shared/types/branded.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const sqlDir    = join(__dirname, '../../../sql/billing');

function sql(file: string): string {
  return readFileSync(join(sqlDir, file), 'utf-8');
}

const Q = {
  insertEvent:             sql('insert_stripe_webhook_event.sql'),
  markProcessed:           sql('mark_webhook_processed.sql'),
  markError:               sql('mark_webhook_error.sql'),
  findByStripeCustomer:    sql('find_workspace_by_stripe_customer.sql'),
};

// ---------------------------------------------------------------------------
// Repository
// ---------------------------------------------------------------------------

export class StripeWebhookRepository {
  constructor(private readonly db: DatabaseClient) {}

  /**
   * Attempts to claim a Stripe event ID for processing.
   * Returns true if this is a new event (handler must process).
   * Returns false if it is a replay (handler must return 200 immediately).
   *
   * Rules §8.5.2: idempotent on stripe_event_id.
   *
   * @example
   * const isNew = await stripeWebhookRepo.insertEvent('evt_xxx', 'invoice.paid', new Date());
   * if (!isNew) return res.sendStatus(200);
   */
  async insertEvent(
    stripeEventId: string,
    eventType:     string,
    receivedAt:    Date,
  ): Promise<boolean> {
    const { rows } = await this.db.query<{ id: bigint }>(Q.insertEvent, [
      stripeEventId,
      eventType,
      receivedAt,
    ]);
    return rows.length > 0;
  }

  /**
   * Stamps processed_at after a handler completes successfully.
   * Called AFTER the business transaction commits (not inside it) so a
   * mid-handler crash leaves processed_at = NULL, enabling safe Stripe retry.
   *
   * @example
   * await stripeWebhookRepo.markProcessed('evt_xxx', new Date());
   */
  async markProcessed(stripeEventId: string, processedAt: Date): Promise<void> {
    await this.db.query(Q.markProcessed, [stripeEventId, processedAt]);
  }

  /**
   * Stores an error string when a handler throws.
   * The endpoint returns 500; Stripe retries. The idempotency row's
   * processed_at remains NULL so the retry is accepted and business logic
   * re-runs cleanly.
   *
   * @example
   * await stripeWebhookRepo.markError('evt_xxx', 'workspace not found');
   */
  async markError(stripeEventId: string, error: string): Promise<void> {
    await this.db.query(Q.markError, [stripeEventId, error]);
  }

  /**
   * Resolves workspace_id from a Stripe customer ID.
   * Returns null when no match — handler treats this as a stale/orphaned event.
   *
   * @example
   * const workspaceId = await stripeWebhookRepo.findWorkspaceByCustomer('cus_xxx');
   */
  async findWorkspaceByCustomer(stripeCustomerId: string): Promise<WorkspaceId | null> {
    const { rows } = await this.db.query<{ workspace_id: WorkspaceId }>(
      Q.findByStripeCustomer, [stripeCustomerId],
    );
    return rows[0]?.workspace_id ?? null;
  }
}
