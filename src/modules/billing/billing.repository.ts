/**
 * BillingRepository — reads and writes the workspace_billing table.
 * No business logic; only DB↔domain mapping (Rules §7.8).
 *
 * The workspace_billing table is the canonical source of truth for plan and
 * subscription state (Module 12.1).  The BillingPlanResolver (shared/) calls
 * find() for every plan-gated request.
 *
 * No ConsentGuard — billing data is workspace-level configuration, not
 * individual developer data.
 *
 * Rules §5.1: all SQL in sql/billing/*.sql files.
 * Rules §5.6.3: timestamps are TIMESTAMPTZ.
 */

import { readFileSync }    from 'node:fs';
import { join, dirname }   from 'node:path';
import { fileURLToPath }   from 'node:url';
import type { DatabaseClient } from '../../shared/db/types.js';
import type { WorkspaceId }    from '../../shared/types/branded.js';
import type { Plan }           from '../../shared/billing/plan-limits.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const sqlDir    = join(__dirname, '../../../sql/billing');

function sql(file: string): string {
  return readFileSync(join(sqlDir, file), 'utf-8');
}

const Q = {
  selectSubscription:     sql('select_subscription.sql'),
  upsertSubscriptionFree: sql('upsert_subscription_free.sql'),
  updateSubscription:     sql('update_subscription.sql'),
  startTrial:             sql('start_trial.sql'),
  findTrialingExpired:    sql('find_trialing_expired.sql'),
  expireTrial:            sql('expire_trial.sql'),
};

// ---------------------------------------------------------------------------
// Row type
// ---------------------------------------------------------------------------

export interface SubscriptionRow {
  workspace_id:           WorkspaceId;
  plan:                   Plan;
  status:                 'trialing' | 'active' | 'past_due' | 'canceled' | 'grace';
  billing_interval:       'monthly' | 'annual' | null;
  stripe_customer_id:     string | null;
  stripe_subscription_id: string | null;
  trial_ends_at:          Date | null;
  /** True once a trial has ever been started — prevents re-trial (Module 12.2). */
  trial_used:             boolean;
  current_period_start:   Date | null;
  current_period_end:     Date | null;
  grace_until:            Date | null;
  canceled_at:            Date | null;
  created_at:             Date;
  updated_at:             Date;
}

export interface UpdateSubscriptionInput {
  plan:                   Plan;
  status:                 SubscriptionRow['status'];
  billingInterval:        'monthly' | 'annual' | null;
  stripeCustomerId:       string | null;
  stripeSubscriptionId:   string | null;
  trialEndsAt:            Date | null;
  currentPeriodStart:     Date | null;
  currentPeriodEnd:       Date | null;
  graceUntil:             Date | null;
  canceledAt:             Date | null;
}

// ---------------------------------------------------------------------------
// Repository
// ---------------------------------------------------------------------------

export class BillingRepository {
  constructor(private readonly db: DatabaseClient) {}

  /**
   * Fetches the subscription row for a workspace.
   * Returns null if no row exists — callers treat missing row as
   * plan='free', status='active' (same as a newly-created workspace).
   *
   * @example
   * const sub = await billingRepo.find(workspaceId);
   * const plan = sub?.plan ?? 'free';
   */
  async find(
    workspaceId: WorkspaceId,
    client:      DatabaseClient = this.db,
  ): Promise<SubscriptionRow | null> {
    const { rows } = await client.query<SubscriptionRow>(
      Q.selectSubscription,
      [workspaceId],
    );
    return rows[0] ?? null;
  }

  /**
   * Inserts a free-plan row for a newly-created workspace.
   * ON CONFLICT DO NOTHING — safe to call inside workspace creation tx.
   * Rules §5.4.1: called within withTransaction() in WorkspacesService.create().
   *
   * @example
   * await billingRepo.upsertFree(workspaceId, tx);
   */
  async upsertFree(
    workspaceId: WorkspaceId,
    tx:          DatabaseClient,
  ): Promise<void> {
    await tx.query(Q.upsertSubscriptionFree, [workspaceId]);
  }

  /**
   * Updates the subscription row after a Stripe webhook event.
   * Returns null if the workspace_id is not found (stale event).
   * Called inside a SERIALIZABLE transaction (Rules §5.4.2).
   *
   * @example
   * const updated = await billingRepo.update(workspaceId, {
   *   plan: 'growth',
   *   status: 'active',
   *   billingInterval: 'monthly',
   *   stripeCustomerId: 'cus_xxx',
   *   stripeSubscriptionId: 'sub_xxx',
   *   trialEndsAt: null,
   *   currentPeriodStart: new Date(),
   *   currentPeriodEnd: addMonths(new Date(), 1),
   *   graceUntil: null,
   *   canceledAt: null,
   * }, tx);
   */
  async update(
    workspaceId: WorkspaceId,
    input:       UpdateSubscriptionInput,
    tx:          DatabaseClient,
  ): Promise<SubscriptionRow | null> {
    const { rows } = await tx.query<SubscriptionRow>(
      Q.updateSubscription,
      [
        workspaceId,
        input.plan,
        input.status,
        input.billingInterval,
        input.stripeCustomerId,
        input.stripeSubscriptionId,
        input.trialEndsAt,
        input.currentPeriodStart,
        input.currentPeriodEnd,
        input.graceUntil,
        input.canceledAt,
      ],
    );
    return rows[0] ?? null;
  }

  /**
   * Atomically starts a 14-day Growth trial.
   * Returns the updated row on success, or null when the precondition
   * (plan='free' AND trial_used=false) is not met — caller throws the
   * appropriate AppError.
   *
   * Must be called inside a SERIALIZABLE transaction (Rules §5.4.2).
   *
   * @example
   * const row = await billingRepo.startTrial(workspaceId, trialEndsAt, tx);
   * if (!row) throw new AppError('TRIAL_ALREADY_USED', {});
   */
  async startTrial(
    workspaceId:  WorkspaceId,
    trialEndsAt:  Date,
    tx:           DatabaseClient,
  ): Promise<SubscriptionRow | null> {
    const { rows } = await tx.query<SubscriptionRow>(Q.startTrial, [
      workspaceId,
      trialEndsAt,
    ]);
    return rows[0] ?? null;
  }

  /**
   * Returns workspace IDs whose trials have expired without a paid Stripe
   * subscription (stripe_subscription_id IS NULL). Used by the hourly
   * billing.trial_expiry_check worker. Returns up to 500 rows per call.
   *
   * @example
   * const ids = await billingRepo.findTrialingExpired();
   * for (const id of ids) { await trialService.expireOneTrial(id); }
   */
  async findTrialingExpired(): Promise<WorkspaceId[]> {
    const { rows } = await this.db.query<{ workspace_id: WorkspaceId }>(
      Q.findTrialingExpired,
      [],
    );
    return rows.map((r) => r.workspace_id);
  }

  /**
   * Downgrades a single expired trial workspace to plan='free', status='active'.
   * Returns the updated row, or null when the precondition check in the SQL
   * WHERE clause fails (idempotent — safe if another worker already expired it).
   *
   * Must be called inside a SERIALIZABLE transaction (Rules §5.4.2).
   *
   * @example
   * const row = await billingRepo.expireTrial(workspaceId, tx);
   * if (!row) return; // already expired by concurrent worker
   */
  async expireTrial(
    workspaceId: WorkspaceId,
    tx:          DatabaseClient,
  ): Promise<SubscriptionRow | null> {
    const { rows } = await tx.query<SubscriptionRow>(Q.expireTrial, [workspaceId]);
    return rows[0] ?? null;
  }
}
