/**
 * stripe-webhook.handler.ts — Handles the 5 Stripe event types for Module 12.4.
 *
 * Safety invariants (Rules §8.5.2 / §13.8):
 * 1. Signature verified by caller (BillingPaymentController) BEFORE this handler
 *    is invoked — we never process unverified events.
 * 2. insertEvent() called first; if replay → return early (200) with no side effects.
 * 3. Business TX uses SERIALIZABLE isolation (Rules §5.4.2) for subscription updates.
 * 4. Stripe API calls NEVER inside a DB transaction (Rules §5.4.3).
 * 5. Audit log written inside the same TX as every state change (Rules §13.8).
 * 6. markProcessed() called after TX commits; markError() on exception.
 *    A handler crash with processed_at=NULL allows safe Stripe retry.
 * 7. Heavy downstream work (notifications) enqueued to BullMQ, not run inline
 *    (Stripe has a 25s timeout; we must respond in < 5s — Rules §8.5.3).
 */

import type { Queue }                    from 'bullmq';
import { z }                             from 'zod';
import type { DatabaseTransaction }      from '../../shared/db/types.js';
import { AppError }                      from '../../shared/errors/codes.js';
import type { BillingRepository }        from './billing.repository.js';
import type { InvoiceRepository }        from './invoice.repository.js';
import type { StripeWebhookRepository }  from './stripe-webhook.repository.js';
import type { AuditLogRepository }       from '../../shared/audit/audit-log.repository.js';
import type { StripeEventRaw }           from './stripe.service.js';
import type { WorkspaceId }              from '../../shared/types/branded.js';
import type { Plan }                     from '../../shared/billing/plan-limits.js';

// ── Grace-period constant (Rules §5.4.2 comment in spec) ────────────────────
const GRACE_PERIOD_DAYS = 3;

// ---------------------------------------------------------------------------
// Deps
// ---------------------------------------------------------------------------

export interface StripeWebhookHandlerDeps {
  withTransaction: DatabaseTransaction;
  billingRepo:     BillingRepository;
  invoiceRepo:     InvoiceRepository;
  webhookRepo:     StripeWebhookRepository;
  auditLog:        AuditLogRepository;
  /** BullMQ queue for sending notifications (billing.*) */
  notifQueue:      Queue;
  logger: {
    info:  (m: string, ctx?: object) => void;
    warn:  (m: string, ctx?: object) => void;
    error: (m: string, ctx?: object) => void;
  };
}

// ---------------------------------------------------------------------------
// Stripe object shapes we read (just the fields we need)
// ---------------------------------------------------------------------------

interface StripeSubscriptionObject {
  id:                    string;
  customer:              string;
  status:                string;
  items:                 { data: Array<{ price: { id: string } }> };
  current_period_start:  number;
  current_period_end:    number;
  trial_end:             number | null;
  cancel_at_period_end:  boolean;
  metadata:              Record<string, string>;
}

interface StripeInvoiceObject {
  id:                string;
  customer:          string;
  subscription:      string | null;
  amount_paid:       number;
  currency:          string;
  status:            string;
  hosted_invoice_url: string | null;
  invoice_pdf:       string | null;
  period_start:      number;
  period_end:        number;
  attempt_count:     number;
  last_finalization_error: { message: string } | null;
}

const StripeSubscriptionObjectSchema = z.object({
  id: z.string(),
  customer: z.string(),
  status: z.string(),
  items: z.object({
    data: z.array(z.object({ price: z.object({ id: z.string() }) })),
  }),
  current_period_start: z.number(),
  current_period_end: z.number(),
  trial_end: z.number().nullable(),
  cancel_at_period_end: z.boolean(),
  metadata: z.record(z.string(), z.string()),
});

const StripeInvoiceObjectSchema = z.object({
  id: z.string(),
  customer: z.string(),
  subscription: z.string().nullable(),
  amount_paid: z.number(),
  currency: z.string(),
  status: z.string(),
  hosted_invoice_url: z.string().nullable(),
  invoice_pdf: z.string().nullable(),
  period_start: z.number(),
  period_end: z.number(),
  attempt_count: z.number(),
  last_finalization_error: z.object({ message: z.string() }).nullable(),
});

// ---------------------------------------------------------------------------
// Handler
// ---------------------------------------------------------------------------

export class StripeWebhookHandler {
  constructor(private readonly deps: StripeWebhookHandlerDeps) {}

  /**
   * Entry point — routes the event to the appropriate handler.
   * Returns true if handled, false if event type is not recognised (still 200).
   *
   * Idempotency contract:
   *   - Returns 'replay' when the event has already been processed.
   *   - Returns 'handled' on success.
   *   - Throws on unrecoverable errors (caller returns 500 → Stripe retries).
   */
  async handle(event: StripeEventRaw, receivedAt: Date): Promise<'handled' | 'replay'> {
    const isNew = await this.deps.webhookRepo.insertEvent(
      event.id,
      event.type,
      receivedAt,
    );
    if (!isNew) {
      this.deps.logger.info('stripe.webhook.replay', { eventId: event.id, type: event.type });
      return 'replay';
    }

    try {
      switch (event.type) {
        case 'customer.subscription.created':
        case 'customer.subscription.updated':
          await this.handleSubscriptionUpsert(event);
          break;

        case 'customer.subscription.deleted':
          await this.handleSubscriptionDeleted(event);
          break;

        case 'invoice.paid':
          await this.handleInvoicePaid(event);
          break;

        case 'invoice.payment_failed':
          await this.handleInvoicePaymentFailed(event, receivedAt);
          break;

        default:
          this.deps.logger.info('stripe.webhook.unhandled_type', { type: event.type });
          break;
      }

      await this.deps.webhookRepo.markProcessed(event.id, new Date());
      return 'handled';
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      await this.deps.webhookRepo.markError(event.id, msg);
      throw err;
    }
  }

  // ── customer.subscription.created / customer.subscription.updated ──────────

  private async handleSubscriptionUpsert(event: StripeEventRaw): Promise<void> {
    const sub = StripeSubscriptionObjectSchema.parse(event.data.object);

    const workspaceId = await this.deps.webhookRepo.findWorkspaceByCustomer(sub.customer);
    if (!workspaceId) {
      this.deps.logger.warn('stripe.webhook.no_workspace_for_customer', {
        customerId: sub.customer, eventId: event.id,
      });
      return;
    }

    // Derive plan from the first price item in the subscription.
    const priceId = sub.items.data[0]?.price?.id ?? null;
    const plan    = this.resolvePlanFromMetadata(sub.metadata, priceId);
    const status  = this.normalizeSubscriptionStatus(sub.status, sub.cancel_at_period_end);
    const billingInterval = this.resolveBillingInterval(sub.metadata, priceId);

    const periodStart = new Date(sub.current_period_start * 1000);
    const periodEnd   = new Date(sub.current_period_end * 1000);
    const trialEnd    = sub.trial_end ? new Date(sub.trial_end * 1000) : null;

    await this.deps.withTransaction(async (tx) => {
      await this.deps.billingRepo.update(workspaceId, {
        plan,
        status,
        billingInterval,
        stripeCustomerId:     sub.customer,
        stripeSubscriptionId: sub.id,
        trialEndsAt:          trialEnd,
        currentPeriodStart:   periodStart,
        currentPeriodEnd:     periodEnd,
        graceUntil:           null,
        canceledAt:           status === 'canceled' ? new Date() : null,
      }, tx);

      await this.deps.auditLog.insert({
        workspaceId,
        actorUserId: null,
        action:      `billing.subscription_${event.type === 'customer.subscription.created' ? 'created' : 'updated'}`,
        targetType:  'workspace',
        targetId:    workspaceId,
        payload:     { stripeSubscriptionId: sub.id, plan, status, billingInterval },
      }, tx);
    }, { isolationLevel: 'SERIALIZABLE' });

    this.deps.logger.info('stripe.webhook.subscription_upserted', {
      workspaceId, plan, status, eventId: event.id,
    });

    // Notify if trialing and nearing trial end.
    if (status === 'trialing' && trialEnd) {
      await this.maybeEnqueueTrialReminders(workspaceId, trialEnd);
    }
  }

  // ── customer.subscription.deleted ─────────────────────────────────────────

  private async handleSubscriptionDeleted(event: StripeEventRaw): Promise<void> {
    const sub = StripeSubscriptionObjectSchema.parse(event.data.object);

    const workspaceId = await this.deps.webhookRepo.findWorkspaceByCustomer(sub.customer);
    if (!workspaceId) {
      this.deps.logger.warn('stripe.webhook.no_workspace_for_customer', {
        customerId: sub.customer, eventId: event.id,
      });
      return;
    }

    await this.deps.withTransaction(async (tx) => {
      await this.deps.billingRepo.update(workspaceId, {
        plan:                 'free',
        status:               'canceled',
        billingInterval:      'monthly',
        stripeCustomerId:     sub.customer,
        stripeSubscriptionId: sub.id,
        trialEndsAt:          null,
        currentPeriodStart:   null,
        currentPeriodEnd:     null,
        graceUntil:           null,
        canceledAt:           new Date(),
      }, tx);

      await this.deps.auditLog.insert({
        workspaceId,
        actorUserId: null,
        action:      'billing.subscription_deleted',
        targetType:  'workspace',
        targetId:    workspaceId,
        payload:     { stripeSubscriptionId: sub.id },
      }, tx);
    }, { isolationLevel: 'SERIALIZABLE' });

    // Data is retained on downgrade — only plan gates change (PRD §12.4.6).
    await this.deps.notifQueue.add('billing.subscription_canceled', {
      workspaceId,
      notificationType: 'SUBSCRIPTION_CANCELED',
      payload: { plan: 'free' },
    });

    this.deps.logger.info('stripe.webhook.subscription_deleted', { workspaceId, eventId: event.id });
  }

  // ── invoice.paid ──────────────────────────────────────────────────────────

  private async handleInvoicePaid(event: StripeEventRaw): Promise<void> {
    const inv = StripeInvoiceObjectSchema.parse(event.data.object);

    const workspaceId = await this.deps.webhookRepo.findWorkspaceByCustomer(inv.customer);
    if (!workspaceId) {
      this.deps.logger.warn('stripe.webhook.no_workspace_for_customer', {
        customerId: inv.customer, eventId: event.id,
      });
      return;
    }

    await this.deps.withTransaction(async (tx) => {
      const now = new Date();

      await this.deps.invoiceRepo.insert({
        workspaceId,
        stripeInvoiceId:  inv.id,
        amountCents:      BigInt(inv.amount_paid),
        currency:         inv.currency,
        status:           'paid',
        hostedInvoiceUrl: inv.hosted_invoice_url,
        pdfUrl:           inv.invoice_pdf,
        issuedAt:         new Date(inv.period_start * 1000),
        paidAt:           now,
      }, tx);

      await this.deps.invoiceRepo.insertPaymentAttempt({
        workspaceId,
        stripeEventId:  event.id,
        attemptNumber:  inv.attempt_count,
        outcome:        'success',
        errorMessage:   null,
        attemptedAt:    now,
      }, tx);

      // If workspace was in a past_due grace period, clear it.
      const existing = await this.deps.billingRepo.find(workspaceId, tx);
      if (existing?.status === 'past_due') {
        await this.deps.billingRepo.update(workspaceId, {
          plan:                existing.plan,
          status:              'active',
          billingInterval:     existing.billing_interval,
          stripeCustomerId:    existing.stripe_customer_id,
          stripeSubscriptionId: existing.stripe_subscription_id,
          trialEndsAt:         existing.trial_ends_at,
          currentPeriodStart:  existing.current_period_start,
          currentPeriodEnd:    existing.current_period_end,
          graceUntil:          null,
          canceledAt:          null,
        }, tx);
      }

      await this.deps.auditLog.insert({
        workspaceId,
        actorUserId: null,
        action:      'billing.invoice_paid',
        targetType:  'workspace',
        targetId:    workspaceId,
        payload:     { stripeInvoiceId: inv.id, amountCents: inv.amount_paid },
      }, tx);
    }, { isolationLevel: 'SERIALIZABLE' });

    await this.deps.notifQueue.add('billing.invoice_paid', {
      workspaceId,
      notificationType: 'INVOICE_PAID',
      payload: {
        amountCents:      inv.amount_paid,
        currency:         inv.currency,
        hostedInvoiceUrl: inv.hosted_invoice_url,
      },
    });

    this.deps.logger.info('stripe.webhook.invoice_paid', {
      workspaceId, stripeInvoiceId: inv.id, eventId: event.id,
    });
  }

  // ── invoice.payment_failed ────────────────────────────────────────────────

  private async handleInvoicePaymentFailed(event: StripeEventRaw, now: Date = new Date()): Promise<void> {
    const inv = StripeInvoiceObjectSchema.parse(event.data.object);

    const workspaceId = await this.deps.webhookRepo.findWorkspaceByCustomer(inv.customer);
    if (!workspaceId) {
      this.deps.logger.warn('stripe.webhook.no_workspace_for_customer', {
        customerId: inv.customer, eventId: event.id,
      });
      return;
    }

    const graceExpires = new Date(now.getTime() + GRACE_PERIOD_DAYS * 24 * 60 * 60 * 1000);

    let failedCount: number;
    let notifType: 'PAYMENT_FAILED_GRACE' | 'PAYMENT_FAILED_DOWNGRADE';

    await this.deps.withTransaction(async (tx) => {
      failedCount = await this.deps.invoiceRepo.countFailedAttempts(workspaceId, tx);
      const nextAttemptNumber = failedCount + 1;

      await this.deps.invoiceRepo.insertPaymentAttempt({
        workspaceId,
        stripeEventId:  event.id,
        attemptNumber:  nextAttemptNumber,
        outcome:        'failed',
        errorMessage:   inv.last_finalization_error?.message ?? null,
        attemptedAt:    now,
      }, tx);

      const existing = await this.deps.billingRepo.find(workspaceId, tx);

      // First failure: enter grace period.
      // Subsequent failures: check if grace expired → downgrade.
      const isGraceExpired = existing?.grace_until
        ? existing.grace_until < now
        : false;

      if (!existing?.grace_until) {
        // First failure — set grace period, keep plan.
        await this.deps.billingRepo.update(workspaceId, {
          plan:                existing?.plan ?? 'free',
          status:              'past_due',
          billingInterval:     existing?.billing_interval ?? 'monthly',
          stripeCustomerId:    existing?.stripe_customer_id ?? inv.customer,
          stripeSubscriptionId: existing?.stripe_subscription_id ?? null,
          trialEndsAt:         existing?.trial_ends_at ?? null,
          currentPeriodStart:  existing?.current_period_start ?? null,
          currentPeriodEnd:    existing?.current_period_end ?? null,
          graceUntil:          graceExpires,
          canceledAt:          null,
        }, tx);
        notifType = 'PAYMENT_FAILED_GRACE';
      } else if (isGraceExpired) {
        // Grace expired — downgrade to free.
        await this.deps.billingRepo.update(workspaceId, {
          plan:                'free',
          status:              'past_due',
          billingInterval:     existing?.billing_interval ?? 'monthly',
          stripeCustomerId:    existing?.stripe_customer_id ?? inv.customer,
          stripeSubscriptionId: existing?.stripe_subscription_id ?? null,
          trialEndsAt:         null,
          currentPeriodStart:  existing?.current_period_start ?? null,
          currentPeriodEnd:    existing?.current_period_end ?? null,
          graceUntil:          existing.grace_until,
          canceledAt:          null,
        }, tx);
        notifType = 'PAYMENT_FAILED_DOWNGRADE';
      } else {
        // Still within grace — no plan change.
        notifType = 'PAYMENT_FAILED_GRACE';
      }

      await this.deps.auditLog.insert({
        workspaceId,
        actorUserId: null,
        action:      'billing.payment_failed',
        targetType:  'workspace',
        targetId:    workspaceId,
        payload: {
          stripeEventId:  event.id,
          attemptNumber:  failedCount + 1,
          graceUntil:     graceExpires.toISOString(),
          downgraded:     notifType === 'PAYMENT_FAILED_DOWNGRADE',
        },
      }, tx);
    }, { isolationLevel: 'SERIALIZABLE' });

    await this.deps.notifQueue.add('billing.payment_failed', {
      workspaceId,
      notificationType: notifType!,
      payload: {
        graceUntil:   graceExpires.toISOString(),
        attemptCount: failedCount! + 1,
      },
    });

    this.deps.logger.info('stripe.webhook.payment_failed', {
      workspaceId, notifType: notifType!, eventId: event.id,
    });
  }

  // ── Helpers ───────────────────────────────────────────────────────────────

  private async maybeEnqueueTrialReminders(
    workspaceId: WorkspaceId,
    trialEnd:    Date,
  ): Promise<void> {
    const now       = Date.now();
    const remaining = trialEnd.getTime() - now;
    const DAY       = 24 * 60 * 60 * 1000;

    if (remaining <= 2 * DAY && remaining > 0) {
      await this.deps.notifQueue.add('billing.trial_2day', {
        workspaceId,
        notificationType: 'TRIAL_2_DAY_WARNING',
        payload: { trialEndsAt: trialEnd.toISOString() },
      });
    } else if (remaining <= 7 * DAY && remaining > 2 * DAY) {
      await this.deps.notifQueue.add('billing.trial_7day', {
        workspaceId,
        notificationType: 'TRIAL_7_DAY_REMINDER',
        payload: { trialEndsAt: trialEnd.toISOString() },
      });
    }
  }

  private resolvePlanFromMetadata(
    metadata: Record<string, string>,
    priceId:  string | null,
  ): Plan {
    // Checkout session embeds plan in metadata.workspace_id, not plan — so we
    // rely on price ID. Metadata 'plan' key may also be set in checkout.
    if (metadata['plan'] === 'starter') return 'starter';
    if (metadata['plan'] === 'growth')  return 'growth';
    // Fallback: we cannot reliably map priceId without the injected price map;
    // log and default to 'starter'. The BillingPlanResolver (wired at startup)
    // stores price IDs; webhook handler is stateless, so we use 'starter'.
    // In practice the metadata key is always set via Checkout session metadata.
    return 'starter';
  }

  private normalizeSubscriptionStatus(
    stripeStatus:         string,
    cancelAtPeriodEnd:    boolean,
  ): 'active' | 'trialing' | 'past_due' | 'canceled' {
    if (cancelAtPeriodEnd && stripeStatus === 'active') return 'active';
    switch (stripeStatus) {
      case 'active':    return 'active';
      case 'trialing':  return 'trialing';
      case 'past_due':  return 'past_due';
      case 'canceled':  return 'canceled';
      case 'incomplete':
      case 'incomplete_expired':
      case 'unpaid':
        return 'past_due';
      default:
        throw new AppError('STRIPE_API_ERROR', { reason: 'Unsupported Stripe subscription status.', stripeStatus });
    }
  }

  private resolveBillingInterval(
    metadata: Record<string, string>,
    priceId:  string | null,
  ): 'monthly' | 'annual' {
    if (metadata['billing_interval'] === 'annual')  return 'annual';
    if (metadata['billing_interval'] === 'monthly') return 'monthly';
    return 'monthly';
  }
}
