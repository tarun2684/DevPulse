/**
 * stripe.service.ts — Stripe Checkout, Customer Portal, and cancellation
 * for Module 12.4 Payment.
 *
 * Design:
 * - NEVER accepts raw card data (PRD §12.4 + PCI-DSS). All card capture happens
 *   inside Stripe-hosted Checkout / Customer Portal pages.
 * - All Stripe SDK calls go through this service; controllers never touch the
 *   Stripe SDK directly (Rules §7.5 — no business logic in controllers).
 * - Audit log is written in the same transaction as every state change
 *   (Rules §13.8 / §4.7.1). Audit writes are always in the caller's TX.
 * - Stripe API calls happen OUTSIDE database transactions (Rules §5.4.3 —
 *   no external I/O inside a transaction). The pattern is:
 *     1. Read workspace_billing in a short TX to validate state.
 *     2. Call Stripe API (outside any TX).
 *     3. Write audit log in a short TX.
 * - Rules §8.5.1: Stripe calls wrapped with retry/backoff. The wrapper is
 *   injected via StripeClient interface so tests can substitute a fake.
 *
 * Annual pricing per PRD §12.4: 10 months price (2 months free).
 *   starter annual  = 2900 × 10 = 29000 cents
 *   growth annual   = 5900 × 10 = 59000 cents
 */

import type { WorkspaceId, UserId }       from '../../shared/types/branded.js';
import type { BillingRepository }          from './billing.repository.js';
import type { AuditLogRepository }         from '../../shared/audit/audit-log.repository.js';
import type { WorkspacesRepository }       from '../workspaces/workspaces.repository.js';
import type { DatabaseClient }             from '../../shared/db/types.js';
import { AppError }                        from '../../shared/errors/codes.js';
import type { Plan }                       from '../../shared/billing/plan-limits.js';

// ---------------------------------------------------------------------------
// StripeClient interface — injected so tests can substitute a fake
// ---------------------------------------------------------------------------

export interface StripeCheckoutSession {
  url: string;
  id:  string;
}

export interface StripePortalSession {
  url: string;
}

export interface StripeCancelResult {
  cancelAtPeriodEnd: boolean;
}

/**
 * Provider-agnostic Stripe client interface.
 * Production implementation wraps the official `stripe` npm package.
 * Tests inject a fake that never makes network calls.
 */
export interface StripeClient {
  createCheckoutSession(params: {
    customerId:         string | null;
    customerEmail:      string | null;
    priceId:            string;
    successUrl:         string;
    cancelUrl:          string;
    workspaceId:        string;
    trialFromPlan:      boolean;
  }): Promise<StripeCheckoutSession>;

  createPortalSession(params: {
    customerId:  string;
    returnUrl:   string;
  }): Promise<StripePortalSession>;

  cancelSubscriptionAtPeriodEnd(stripeSubscriptionId: string): Promise<StripeCancelResult>;

  constructWebhookEvent(payload: Buffer, signature: string, secret: string): StripeEventRaw;
}

/** Opaque Stripe event — we only read the fields we care about in handlers. */
export interface StripeEventRaw {
  id:     string;
  type:   string;
  data:   { object: Record<string, unknown> };
}

// ---------------------------------------------------------------------------
// Plan → Stripe price ID map
// ---------------------------------------------------------------------------

/**
 * Maps plan × billingInterval to the Stripe Price ID.
 * Price IDs are injected via environment config — never hardcoded here.
 * The map is built once at startup from env vars and injected into StripeService.
 */
export interface StripePriceIds {
  starter_monthly: string;
  starter_annual:  string;
  growth_monthly:  string;
  growth_annual:   string;
}

// ---------------------------------------------------------------------------
// StripeService
// ---------------------------------------------------------------------------

export interface StripeServiceDeps {
  stripe:          StripeClient;
  billingRepo:     BillingRepository;
  workspacesRepo:  WorkspacesRepository;
  auditLog:        AuditLogRepository;
  db:              DatabaseClient;
  priceIds:        StripePriceIds;
  /** Base URL of the application — used to build Checkout success/cancel URLs. */
  appBaseUrl:      string;
  /** Webhook signing secret from the Stripe dashboard (loaded from vault). */
  webhookSecret:   string;
  logger: {
    info:  (m: string, ctx?: object) => void;
    error: (m: string, ctx?: object) => void;
  };
}

export class StripeService {
  constructor(private readonly deps: StripeServiceDeps) {}

  // ── Checkout ──────────────────────────────────────────────────────────────

  /**
   * Creates a Stripe Checkout Session for a plan upgrade.
   * NEVER collects card data server-side — returns a hosted Checkout URL.
   * Writes an audit log entry inside a transaction.
   *
   * Rules §11.5.1: no raw card data ever touches our servers.
   * Rules §8.5.1: Stripe call is wrapped with retry/backoff in StripeClient impl.
   *
   * @example
   * const { checkoutUrl } = await stripeService.createCheckoutSession(
   *   workspaceId, actorUserId, 'starter', 'monthly',
   * );
   * // redirect the browser to checkoutUrl
   */
  async createCheckoutSession(
    workspaceId:     WorkspaceId,
    actorUserId:     UserId,
    plan:            'starter' | 'growth',
    billingInterval: 'monthly' | 'annual',
  ): Promise<{ checkoutUrl: string }> {
    const sub = await this.deps.billingRepo.find(workspaceId);

    if (sub && (sub.status === 'active' || sub.status === 'trialing')) {
      throw new AppError('STRIPE_ALREADY_SUBSCRIBED', {
        currentPlan: sub.plan,
        currentStatus: sub.status,
      });
    }

    const ws = await this.deps.workspacesRepo.findById(workspaceId);
    if (!ws) throw new AppError('WORKSPACE_NOT_FOUND', { workspaceId });

    const priceKey = `${plan}_${billingInterval}` as keyof StripePriceIds;
    const priceId  = this.deps.priceIds[priceKey];

    // Stripe SDK call is outside any TX (Rules §5.4.3).
    let session: StripeCheckoutSession;
    try {
      session = await this.deps.stripe.createCheckoutSession({
        customerId:    sub?.stripe_customer_id ?? null,
        customerEmail: sub?.stripe_customer_id ? null : ws.admin_email ?? null,
        priceId,
        successUrl: `${this.deps.appBaseUrl}/billing/success?session_id={CHECKOUT_SESSION_ID}`,
        cancelUrl:  `${this.deps.appBaseUrl}/billing/plans`,
        workspaceId,
        trialFromPlan: !sub || sub.plan === 'free',
      });
    } catch (err) {
      this.deps.logger.error('stripe.checkout.session_create_failed', {
        workspaceId, plan, billingInterval,
        error: err instanceof Error ? err.message : String(err),
      });
      throw new AppError('STRIPE_API_ERROR', {});
    }

    await this.deps.db.transaction(async (tx: DatabaseClient) => {
      await this.deps.auditLog.insert({
        workspaceId,
        actorUserId,
        action:     'billing.checkout_initiated',
        targetType: 'workspace',
        targetId:   workspaceId,
        payload:    { plan, billingInterval, checkoutSessionId: session.id },
      }, tx);
    });

    this.deps.logger.info('stripe.checkout.session_created', {
      workspaceId, plan, billingInterval, sessionId: session.id,
    });

    return { checkoutUrl: session.url };
  }

  // ── Customer Portal ───────────────────────────────────────────────────────

  /**
   * Creates a Stripe Customer Portal session for self-serve billing management.
   * Through the portal the customer can update card, download invoices, cancel.
   * NEVER collects card data server-side.
   *
   * @example
   * const { portalUrl } = await stripeService.createPortalSession(workspaceId, actorUserId);
   * // redirect the browser to portalUrl
   */
  async createPortalSession(
    workspaceId: WorkspaceId,
    actorUserId: UserId,
  ): Promise<{ portalUrl: string }> {
    const sub = await this.deps.billingRepo.find(workspaceId);

    if (!sub?.stripe_customer_id) {
      throw new AppError('STRIPE_NO_CUSTOMER', { workspaceId });
    }

    let session: StripePortalSession;
    try {
      session = await this.deps.stripe.createPortalSession({
        customerId: sub.stripe_customer_id,
        returnUrl:  `${this.deps.appBaseUrl}/billing`,
      });
    } catch (err) {
      this.deps.logger.error('stripe.portal.session_create_failed', {
        workspaceId,
        error: err instanceof Error ? err.message : String(err),
      });
      throw new AppError('STRIPE_API_ERROR', {});
    }

    this.deps.logger.info('stripe.portal.session_created', { workspaceId });

    // Portal redirects are self-serve; no audit log needed (portal actions
    // generate Stripe events which are recorded by the webhook handler).
    return { portalUrl: session.url };
  }

  // ── Cancel ────────────────────────────────────────────────────────────────

  /**
   * Schedules subscription cancellation at period end via Stripe API.
   * Does NOT immediately downgrade — access continues until current_period_end.
   * The webhook handler (customer.subscription.updated / deleted) handles the
   * actual plan transition when Stripe fires the event at period end.
   *
   * @example
   * await stripeService.cancelSubscription(workspaceId, actorUserId, 'Not using it');
   */
  async cancelSubscription(
    workspaceId: WorkspaceId,
    actorUserId: UserId,
    reason:      string | null,
  ): Promise<void> {
    const sub = await this.deps.billingRepo.find(workspaceId);

    if (!sub?.stripe_subscription_id) {
      throw new AppError('STRIPE_NO_CUSTOMER', { workspaceId });
    }

    if (sub.status === 'canceled') {
      throw new AppError('STRIPE_ALREADY_SUBSCRIBED', {
        detail: 'Subscription is already canceled.',
      });
    }

    try {
      await this.deps.stripe.cancelSubscriptionAtPeriodEnd(sub.stripe_subscription_id);
    } catch (err) {
      this.deps.logger.error('stripe.cancel.failed', {
        workspaceId,
        error: err instanceof Error ? err.message : String(err),
      });
      throw new AppError('STRIPE_API_ERROR', {});
    }

    // Write audit log + update local canceled_at to reflect admin intent.
    await this.deps.db.transaction(async (tx: DatabaseClient) => {
      await this.deps.billingRepo.update(workspaceId, {
        plan:                  sub.plan,
        status:                sub.status,
        billingInterval:       sub.billing_interval,
        stripeCustomerId:      sub.stripe_customer_id,
        stripeSubscriptionId:  sub.stripe_subscription_id,
        trialEndsAt:           sub.trial_ends_at,
        currentPeriodStart:    sub.current_period_start,
        currentPeriodEnd:      sub.current_period_end,
        graceUntil:            sub.grace_until,
        canceledAt:            new Date(),
      }, tx);

      await this.deps.auditLog.insert({
        workspaceId,
        actorUserId,
        action:     'billing.subscription_canceled',
        targetType: 'workspace',
        targetId:   workspaceId,
        payload:    { plan: sub.plan, reason },
      }, tx);
    });

    this.deps.logger.info('stripe.cancel.scheduled', { workspaceId, plan: sub.plan });
  }

  // ── Webhook event construction ─────────────────────────────────────────────

  /**
   * Verifies the Stripe-Signature header and constructs the event object.
   * Throws STRIPE_SIGNATURE_INVALID on any verification failure.
   * Rules §11.5.1: signature verified BEFORE any side effect.
   *
   * @example
   * const event = stripeService.constructWebhookEvent(rawBody, signature);
   */
  constructWebhookEvent(rawBody: Buffer, signature: string): StripeEventRaw {
    try {
      return this.deps.stripe.constructWebhookEvent(
        rawBody,
        signature,
        this.deps.webhookSecret,
      );
    } catch {
      throw new AppError('STRIPE_SIGNATURE_INVALID', {});
    }
  }

  /** Resolves the Stripe Price ID for a plan × interval combination. */
  getPriceId(plan: 'starter' | 'growth', interval: 'monthly' | 'annual'): string {
    const key = `${plan}_${interval}` as keyof StripePriceIds;
    return this.deps.priceIds[key];
  }

  /** Maps a Stripe price ID back to a DevPulse Plan. Returns null for unknown prices. */
  planFromPriceId(priceId: string): Plan | null {
    const { priceIds } = this.deps;
    if (priceId === priceIds.starter_monthly || priceId === priceIds.starter_annual) {
      return 'starter';
    }
    if (priceId === priceIds.growth_monthly || priceId === priceIds.growth_annual) {
      return 'growth';
    }
    return null;
  }

  /** Maps a Stripe price ID to a billing interval. */
  intervalFromPriceId(priceId: string): 'monthly' | 'annual' | null {
    const { priceIds } = this.deps;
    if (priceId === priceIds.starter_annual || priceId === priceIds.growth_annual) {
      return 'annual';
    }
    if (priceId === priceIds.starter_monthly || priceId === priceIds.growth_monthly) {
      return 'monthly';
    }
    return null;
  }
}
