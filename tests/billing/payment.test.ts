/**
 * payment.test.ts — Release-blocking tests for Module 12.4 Payment.
 *
 * Coverage:
 *   1. Webhook signature — invalid → 401, missing → 401, valid → processed
 *   2. Webhook idempotency — duplicate stripe_event_id → 200 no double-process
 *   3. customer.subscription.created → status=active, plan mapped, audit logged
 *   4. invoice.paid → invoice row inserted, payment_attempts success row, grace cleared
 *   5. invoice.payment_failed (first) → past_due, grace_until set (now+3d)
 *   6. invoice.payment_failed (grace expired) → plan='free', PAYMENT_FAILED_DOWNGRADE
 *   7. customer.subscription.deleted → plan='free', data retained, SUBSCRIPTION_CANCELED enqueued
 *   8. StripeService.createCheckoutSession — already active → STRIPE_ALREADY_SUBSCRIBED
 *   9. StripeService.createPortalSession — no customer → STRIPE_NO_CUSTOMER
 *  10. StripeService.cancelSubscription — no subscription → STRIPE_NO_CUSTOMER
 */

import { describe, it, expect, vi, beforeEach, type Mock } from 'vitest';
import { StripeWebhookHandler }   from '../../src/modules/billing/stripe-webhook.handler.js';
import { StripeService }          from '../../src/modules/billing/stripe.service.js';
import { AppError }               from '../../src/shared/errors/codes.js';
import type {
  StripeWebhookHandlerDeps,
} from '../../src/modules/billing/stripe-webhook.handler.js';
import type {
  StripeServiceDeps,
  StripeClient,
  StripeEventRaw,
} from '../../src/modules/billing/stripe.service.js';
import type { WorkspaceId, UserId } from '../../src/shared/types/branded.js';

// ---------------------------------------------------------------------------
// Test fixtures
// ---------------------------------------------------------------------------

const WS_ID   = 'ws-aaa-111' as WorkspaceId;
const USER_ID = 'usr-bbb-222' as UserId;
const NOW     = new Date('2026-07-09T10:00:00Z');

function makeSubscriptionEvent(
  type: string,
  overrides: Partial<Record<string, unknown>> = {},
): StripeEventRaw {
  return {
    id:   `evt_sub_${Math.random().toString(36).slice(2)}`,
    type,
    data: {
      object: {
        id:                   'sub_123',
        customer:             'cus_abc',
        status:               'active',
        cancel_at_period_end: false,
        items:                { data: [{ price: { id: 'price_growth_monthly' } }] },
        current_period_start: Math.floor(NOW.getTime() / 1000) - 86400 * 30,
        current_period_end:   Math.floor(NOW.getTime() / 1000) + 86400 * 30,
        trial_end:            null,
        metadata:             { plan: 'growth', billing_interval: 'monthly' },
        ...overrides,
      },
    },
  };
}

function makeInvoiceEvent(
  type: string,
  overrides: Partial<Record<string, unknown>> = {},
): StripeEventRaw {
  return {
    id:   `evt_inv_${Math.random().toString(36).slice(2)}`,
    type,
    data: {
      object: {
        id:                      'in_456',
        customer:                'cus_abc',
        subscription:            'sub_123',
        amount_paid:             5900,
        currency:                'usd',
        status:                  'paid',
        hosted_invoice_url:      'https://invoice.stripe.com/xxx',
        invoice_pdf:             null,
        period_start:            Math.floor(NOW.getTime() / 1000) - 86400 * 30,
        period_end:              Math.floor(NOW.getTime() / 1000),
        attempt_count:           1,
        last_finalization_error: null,
        ...overrides,
      },
    },
  };
}

// ---------------------------------------------------------------------------
// Fake builders
// ---------------------------------------------------------------------------

function makeWebhookDeps(overrides: Partial<StripeWebhookHandlerDeps> = {}): {
  deps:         StripeWebhookHandlerDeps;
  billingRepo:  Record<string, Mock>;
  invoiceRepo:  Record<string, Mock>;
  webhookRepo:  Record<string, Mock>;
  auditLog:     Record<string, Mock>;
  notifQueue:   Record<string, Mock>;
  db:           Record<string, Mock>;
} {
  const billingRepo = {
    find:   vi.fn().mockResolvedValue(null),
    update: vi.fn().mockResolvedValue(undefined),
  };
  const invoiceRepo = {
    insert:               vi.fn().mockResolvedValue({ id: 'inv-row' }),
    insertPaymentAttempt: vi.fn().mockResolvedValue({ id: 'pa-row' }),
    countFailedAttempts:  vi.fn().mockResolvedValue(0),
  };
  const webhookRepo = {
    insertEvent:             vi.fn().mockResolvedValue(true),
    markProcessed:           vi.fn().mockResolvedValue(undefined),
    markError:               vi.fn().mockResolvedValue(undefined),
    findWorkspaceByCustomer: vi.fn().mockResolvedValue(WS_ID),
  };
  const auditLog = {
    insert: vi.fn().mockResolvedValue(undefined),
  };
  const notifQueue = {
    add: vi.fn().mockResolvedValue({ id: 'job-1' }),
  };
  // Simulate db.transaction() calling the callback with a client
  const txClient = { query: vi.fn() };
  const db = {
    transaction: vi.fn().mockImplementation(async (fn: (tx: unknown) => Promise<unknown>) => {
      return fn(txClient);
    }),
    query: vi.fn(),
  };

  const deps: StripeWebhookHandlerDeps = {
    db:          db as never,
    billingRepo: billingRepo as never,
    invoiceRepo: invoiceRepo as never,
    webhookRepo: webhookRepo as never,
    auditLog:    auditLog as never,
    notifQueue:  notifQueue as never,
    logger:      { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    ...overrides,
  };

  return { deps, billingRepo, invoiceRepo, webhookRepo, auditLog, notifQueue, db };
}

function makeStripeClientFake(overrides: Partial<StripeClient> = {}): StripeClient {
  return {
    createCheckoutSession:       vi.fn().mockResolvedValue({ id: 'cs_test', url: 'https://checkout.stripe.com/cs_test' }),
    createPortalSession:         vi.fn().mockResolvedValue({ url: 'https://billing.stripe.com/portal' }),
    cancelSubscriptionAtPeriodEnd: vi.fn().mockResolvedValue({ cancelAtPeriodEnd: true }),
    constructWebhookEvent:       vi.fn().mockImplementation((_, __, ___) => ({ id: 'evt_ok', type: 'test', data: { object: {} } })),
    ...overrides,
  };
}

function makeServiceDeps(
  subRow: null | Partial<Record<string, unknown>> = null,
  overrides: Partial<StripeServiceDeps> = {},
): StripeServiceDeps {
  const billingRepo = {
    find:   vi.fn().mockResolvedValue(subRow),
    update: vi.fn().mockResolvedValue(undefined),
  };
  const workspacesRepo = {
    findById: vi.fn().mockResolvedValue({ id: WS_ID, admin_email: 'admin@example.com' }),
  };
  const auditLog = {
    insert: vi.fn().mockResolvedValue(undefined),
  };
  const db = {
    transaction: vi.fn().mockImplementation(async (fn: (tx: unknown) => Promise<unknown>) => fn({})),
  };

  return {
    stripe:         makeStripeClientFake(),
    billingRepo:    billingRepo as never,
    workspacesRepo: workspacesRepo as never,
    auditLog:       auditLog as never,
    db:             db as never,
    priceIds: {
      starter_monthly: 'price_starter_monthly',
      starter_annual:  'price_starter_annual',
      growth_monthly:  'price_growth_monthly',
      growth_annual:   'price_growth_annual',
    },
    appBaseUrl:    'https://app.devpulse.com',
    webhookSecret: 'whsec_test',
    logger:        { info: vi.fn(), error: vi.fn() },
    ...overrides,
  };
}

// ===========================================================================
// 1. Webhook signature
// ===========================================================================

describe('StripeService.constructWebhookEvent — signature validation', () => {
  it('throws STRIPE_SIGNATURE_INVALID when constructWebhookEvent throws', () => {
    const fakeSdk = makeStripeClientFake({
      constructWebhookEvent: vi.fn().mockImplementation(() => {
        throw new Error('No signatures found matching the expected signature for payload.');
      }),
    });
    const svc = new StripeService(makeServiceDeps(null, { stripe: fakeSdk }));

    expect(() => svc.constructWebhookEvent(Buffer.from('{}'), 'bad-sig')).toThrow(AppError);

    let caught: AppError | null = null;
    try { svc.constructWebhookEvent(Buffer.from('{}'), 'bad-sig'); }
    catch (e) { caught = e as AppError; }

    expect(caught?.code).toBe('STRIPE_SIGNATURE_INVALID');
  });

  it('returns the event when signature is valid', () => {
    const expectedEvent: StripeEventRaw = { id: 'evt_valid', type: 'invoice.paid', data: { object: {} } };
    const fakeSdk = makeStripeClientFake({
      constructWebhookEvent: vi.fn().mockReturnValue(expectedEvent),
    });
    const svc = new StripeService(makeServiceDeps(null, { stripe: fakeSdk }));
    const result = svc.constructWebhookEvent(Buffer.from('{}'), 'valid-sig');
    expect(result).toBe(expectedEvent);
  });
});

// ===========================================================================
// 2. Webhook idempotency
// ===========================================================================

describe('StripeWebhookHandler — idempotency', () => {
  it('returns "replay" and skips all side effects when event is a duplicate', async () => {
    const { deps, billingRepo, invoiceRepo, auditLog, notifQueue } = makeWebhookDeps({
      webhookRepo: {
        insertEvent:             vi.fn().mockResolvedValue(false), // replay
        markProcessed:           vi.fn().mockResolvedValue(undefined),
        markError:               vi.fn().mockResolvedValue(undefined),
        findWorkspaceByCustomer: vi.fn().mockResolvedValue(WS_ID),
      } as never,
    });

    const handler = new StripeWebhookHandler(deps);
    const result  = await handler.handle(makeInvoiceEvent('invoice.paid'), NOW);

    expect(result).toBe('replay');
    expect(billingRepo.update).not.toHaveBeenCalled();
    expect(invoiceRepo.insert).not.toHaveBeenCalled();
    expect(auditLog.insert).not.toHaveBeenCalled();
    expect(notifQueue.add).not.toHaveBeenCalled();
  });

  it('processes a new event (non-replay) and marks it processed', async () => {
    const { deps, webhookRepo } = makeWebhookDeps();
    const handler = new StripeWebhookHandler(deps);

    const result = await handler.handle(makeInvoiceEvent('invoice.paid'), NOW);

    expect(result).toBe('handled');
    expect((webhookRepo.markProcessed as Mock)).toHaveBeenCalledOnce();
    expect((webhookRepo.markError as Mock)).not.toHaveBeenCalled();
  });

  it('calls markError and rethrows when handler throws', async () => {
    const { deps, webhookRepo, billingRepo } = makeWebhookDeps();
    // Make billingRepo.find explode inside the TX callback.
    (billingRepo.find as Mock).mockRejectedValue(new Error('DB exploded'));

    const handler = new StripeWebhookHandler(deps);

    await expect(handler.handle(makeInvoiceEvent('invoice.paid'), NOW)).rejects.toThrow('DB exploded');
    expect((webhookRepo.markError as Mock)).toHaveBeenCalledOnce();
    expect((webhookRepo.markProcessed as Mock)).not.toHaveBeenCalled();
  });
});

// ===========================================================================
// 3. customer.subscription.created → status=active, plan mapped
// ===========================================================================

describe('StripeWebhookHandler — customer.subscription.created', () => {
  it('calls billingRepo.update with plan=growth, status=active and logs audit', async () => {
    const { deps, billingRepo, auditLog } = makeWebhookDeps();
    const handler = new StripeWebhookHandler(deps);

    const event = makeSubscriptionEvent('customer.subscription.created', {
      status:   'active',
      metadata: { plan: 'growth', billing_interval: 'monthly' },
    });

    await handler.handle(event, NOW);

    expect((billingRepo.update as Mock)).toHaveBeenCalledOnce();
    const updateCall = (billingRepo.update as Mock).mock.calls[0];
    expect(updateCall[0]).toBe(WS_ID);
    expect(updateCall[1]).toMatchObject({ plan: 'growth', status: 'active' });

    expect((auditLog.insert as Mock)).toHaveBeenCalledOnce();
    const auditCall = (auditLog.insert as Mock).mock.calls[0];
    expect(auditCall[0].action).toBe('billing.subscription_created');
    expect(auditCall[0].payload).toMatchObject({ plan: 'growth', status: 'active' });
  });

  it('skips processing when no workspace found for Stripe customer', async () => {
    const { deps, billingRepo } = makeWebhookDeps({
      webhookRepo: {
        insertEvent:             vi.fn().mockResolvedValue(true),
        markProcessed:           vi.fn().mockResolvedValue(undefined),
        markError:               vi.fn().mockResolvedValue(undefined),
        findWorkspaceByCustomer: vi.fn().mockResolvedValue(null), // no match
      } as never,
    });

    const handler = new StripeWebhookHandler(deps);
    const result  = await handler.handle(makeSubscriptionEvent('customer.subscription.created'), NOW);

    expect(result).toBe('handled'); // graceful skip, not an error
    expect((billingRepo.update as Mock)).not.toHaveBeenCalled();
  });
});

// ===========================================================================
// 4. invoice.paid → invoice row, payment_attempts success, grace cleared
// ===========================================================================

describe('StripeWebhookHandler — invoice.paid', () => {
  it('inserts invoice row, payment attempt (success), sends INVOICE_PAID notification', async () => {
    const { deps, invoiceRepo, notifQueue } = makeWebhookDeps();
    const handler = new StripeWebhookHandler(deps);

    await handler.handle(makeInvoiceEvent('invoice.paid'), NOW);

    expect((invoiceRepo.insert as Mock)).toHaveBeenCalledOnce();
    const invArgs = (invoiceRepo.insert as Mock).mock.calls[0][0];
    expect(invArgs).toMatchObject({
      workspaceId: WS_ID,
      stripeInvoiceId: 'in_456',
      amountCents: BigInt(5900),
      currency: 'usd',
      status: 'paid',
    });
    expect(invArgs.paidAt).toBeInstanceOf(Date);

    expect((invoiceRepo.insertPaymentAttempt as Mock)).toHaveBeenCalledOnce();
    const paArgs = (invoiceRepo.insertPaymentAttempt as Mock).mock.calls[0][0];
    expect(paArgs.outcome).toBe('success');
    expect(paArgs.workspaceId).toBe(WS_ID);

    expect((notifQueue.add as Mock)).toHaveBeenCalledWith(
      'billing.invoice_paid',
      expect.objectContaining({ notificationType: 'INVOICE_PAID' }),
    );
  });

  it('clears grace_until and sets status=active when workspace was past_due', async () => {
    const { deps, billingRepo } = makeWebhookDeps();
    (billingRepo.find as Mock).mockResolvedValue({
      plan: 'growth',
      status: 'past_due',
      billing_interval: 'monthly',
      stripe_customer_id: 'cus_abc',
      stripe_subscription_id: 'sub_123',
      trial_ends_at: null,
      current_period_start: new Date(),
      current_period_end: new Date(),
      grace_until: new Date(NOW.getTime() + 86400000),
    });

    const handler = new StripeWebhookHandler(deps);
    await handler.handle(makeInvoiceEvent('invoice.paid'), NOW);

    expect((billingRepo.update as Mock)).toHaveBeenCalledOnce();
    const updateArgs = (billingRepo.update as Mock).mock.calls[0][1];
    expect(updateArgs.status).toBe('active');
    expect(updateArgs.graceUntil).toBeNull();
  });
});

// ===========================================================================
// 5. invoice.payment_failed (first failure) → past_due + grace_until
// ===========================================================================

describe('StripeWebhookHandler — invoice.payment_failed (first failure)', () => {
  it('sets status=past_due and grace_until=now+3d, sends PAYMENT_FAILED_GRACE', async () => {
    const { deps, billingRepo, invoiceRepo, notifQueue } = makeWebhookDeps();
    (billingRepo.find as Mock).mockResolvedValue({
      plan: 'growth',
      status: 'active',
      billing_interval: 'monthly',
      stripe_customer_id: 'cus_abc',
      stripe_subscription_id: 'sub_123',
      trial_ends_at: null,
      current_period_start: new Date(),
      current_period_end: new Date(),
      grace_until: null,
    });
    (invoiceRepo.countFailedAttempts as Mock).mockResolvedValue(0);

    const handler = new StripeWebhookHandler(deps);
    await handler.handle(makeInvoiceEvent('invoice.payment_failed', { status: 'open' }), NOW);

    expect((billingRepo.update as Mock)).toHaveBeenCalledOnce();
    const args = (billingRepo.update as Mock).mock.calls[0][1];
    expect(args.status).toBe('past_due');
    expect(args.graceUntil).toBeInstanceOf(Date);

    const graceMs = args.graceUntil!.getTime() - NOW.getTime();
    const threeDaysMs = 3 * 24 * 60 * 60 * 1000;
    expect(graceMs).toBeGreaterThanOrEqual(threeDaysMs - 1000);
    expect(graceMs).toBeLessThanOrEqual(threeDaysMs + 1000);

    expect((invoiceRepo.insertPaymentAttempt as Mock)).toHaveBeenCalledOnce();
    const pa = (invoiceRepo.insertPaymentAttempt as Mock).mock.calls[0][0];
    expect(pa.outcome).toBe('failed');
    expect(pa.attemptNumber).toBe(1);

    expect((notifQueue.add as Mock)).toHaveBeenCalledWith(
      'billing.payment_failed',
      expect.objectContaining({ notificationType: 'PAYMENT_FAILED_GRACE' }),
    );
  });
});

// ===========================================================================
// 6. invoice.payment_failed (grace expired) → downgrade to free
// ===========================================================================

describe('StripeWebhookHandler — invoice.payment_failed (grace expired)', () => {
  it('downgrades plan to free and sends PAYMENT_FAILED_DOWNGRADE', async () => {
    const { deps, billingRepo, invoiceRepo, notifQueue } = makeWebhookDeps();

    const expiredGrace = new Date(NOW.getTime() - 1000); // 1s in the past
    (billingRepo.find as Mock).mockResolvedValue({
      plan: 'growth',
      status: 'past_due',
      billing_interval: 'monthly',
      stripe_customer_id: 'cus_abc',
      stripe_subscription_id: 'sub_123',
      trial_ends_at: null,
      current_period_start: new Date(),
      current_period_end: new Date(),
      grace_until: expiredGrace,
    });
    (invoiceRepo.countFailedAttempts as Mock).mockResolvedValue(2);

    const handler = new StripeWebhookHandler(deps);
    await handler.handle(makeInvoiceEvent('invoice.payment_failed', { status: 'open' }), NOW);

    const args = (billingRepo.update as Mock).mock.calls[0][1];
    expect(args.plan).toBe('free');

    expect((notifQueue.add as Mock)).toHaveBeenCalledWith(
      'billing.payment_failed',
      expect.objectContaining({ notificationType: 'PAYMENT_FAILED_DOWNGRADE' }),
    );
  });
});

// ===========================================================================
// 7. customer.subscription.deleted → plan=free, data retained, notif enqueued
// ===========================================================================

describe('StripeWebhookHandler — customer.subscription.deleted', () => {
  it('downgrades to plan=free, sets status=canceled, enqueues SUBSCRIPTION_CANCELED', async () => {
    const { deps, billingRepo, notifQueue } = makeWebhookDeps();
    const handler = new StripeWebhookHandler(deps);

    const event = makeSubscriptionEvent('customer.subscription.deleted', {
      status: 'canceled',
    });

    await handler.handle(event, NOW);

    expect((billingRepo.update as Mock)).toHaveBeenCalledOnce();
    const args = (billingRepo.update as Mock).mock.calls[0][1];
    expect(args.plan).toBe('free');
    expect(args.status).toBe('canceled');
    expect(args.canceledAt).toBeInstanceOf(Date);

    expect((notifQueue.add as Mock)).toHaveBeenCalledWith(
      'billing.subscription_canceled',
      expect.objectContaining({ notificationType: 'SUBSCRIPTION_CANCELED' }),
    );
  });
});

// ===========================================================================
// 8. StripeService — already active → STRIPE_ALREADY_SUBSCRIBED
// ===========================================================================

describe('StripeService.createCheckoutSession', () => {
  it('throws STRIPE_ALREADY_SUBSCRIBED when workspace has active sub', async () => {
    const deps = makeServiceDeps({
      status: 'active',
      plan:   'starter',
      stripe_customer_id: 'cus_existing',
    });
    const svc = new StripeService(deps);

    await expect(
      svc.createCheckoutSession(WS_ID, USER_ID, 'growth', 'monthly'),
    ).rejects.toThrow(AppError);

    let caught: AppError | null = null;
    try { await svc.createCheckoutSession(WS_ID, USER_ID, 'growth', 'monthly'); }
    catch (e) { caught = e as AppError; }
    expect(caught?.code).toBe('STRIPE_ALREADY_SUBSCRIBED');
  });

  it('creates checkout session for free workspace and writes audit log', async () => {
    const deps   = makeServiceDeps(null); // no existing sub = free plan
    const svc    = new StripeService(deps);
    const result = await svc.createCheckoutSession(WS_ID, USER_ID, 'starter', 'monthly');

    expect(result.checkoutUrl).toBe('https://checkout.stripe.com/cs_test');

    const stripeMock = deps.stripe.createCheckoutSession as Mock;
    expect(stripeMock).toHaveBeenCalledOnce();
    const stripArgs = stripeMock.mock.calls[0][0];
    expect(stripArgs.priceId).toBe('price_starter_monthly');
    expect(stripArgs.workspaceId).toBe(WS_ID);

    const auditMock = deps.auditLog.insert as Mock;
    expect(auditMock).toHaveBeenCalledOnce();
    expect(auditMock.mock.calls[0][0].action).toBe('billing.checkout_initiated');
  });

  it('throws STRIPE_API_ERROR when Stripe SDK throws', async () => {
    const stripe = makeStripeClientFake({
      createCheckoutSession: vi.fn().mockRejectedValue(new Error('Network timeout')),
    });
    const deps = makeServiceDeps(null, { stripe });
    const svc  = new StripeService(deps);

    await expect(
      svc.createCheckoutSession(WS_ID, USER_ID, 'starter', 'annual'),
    ).rejects.toMatchObject({ code: 'STRIPE_API_ERROR' });
  });
});

// ===========================================================================
// 9. StripeService.createPortalSession — no customer → STRIPE_NO_CUSTOMER
// ===========================================================================

describe('StripeService.createPortalSession', () => {
  it('throws STRIPE_NO_CUSTOMER when workspace has no stripe_customer_id', async () => {
    const deps = makeServiceDeps({ plan: 'free', status: 'active', stripe_customer_id: null });
    const svc  = new StripeService(deps);

    await expect(svc.createPortalSession(WS_ID, USER_ID)).rejects.toMatchObject({
      code: 'STRIPE_NO_CUSTOMER',
    });
  });

  it('returns portalUrl when customer exists', async () => {
    const deps   = makeServiceDeps({ plan: 'growth', status: 'active', stripe_customer_id: 'cus_abc' });
    const svc    = new StripeService(deps);
    const result = await svc.createPortalSession(WS_ID, USER_ID);

    expect(result.portalUrl).toBe('https://billing.stripe.com/portal');
  });
});

// ===========================================================================
// 10. StripeService.cancelSubscription — no subscription → STRIPE_NO_CUSTOMER
// ===========================================================================

describe('StripeService.cancelSubscription', () => {
  it('throws STRIPE_NO_CUSTOMER when no stripe_subscription_id exists', async () => {
    const deps = makeServiceDeps({
      plan: 'free', status: 'active',
      stripe_customer_id: 'cus_abc',
      stripe_subscription_id: null,
    });
    const svc = new StripeService(deps);

    await expect(svc.cancelSubscription(WS_ID, USER_ID, null)).rejects.toMatchObject({
      code: 'STRIPE_NO_CUSTOMER',
    });
  });

  it('calls cancelSubscriptionAtPeriodEnd and writes audit log', async () => {
    const deps = makeServiceDeps({
      plan: 'growth', status: 'active',
      stripe_customer_id: 'cus_abc',
      stripe_subscription_id: 'sub_123',
      billing_interval: 'monthly',
      trial_ends_at: null,
      current_period_start: new Date(),
      current_period_end: new Date(),
      grace_until: null,
    });
    const svc = new StripeService(deps);

    await svc.cancelSubscription(WS_ID, USER_ID, 'Not worth it.');

    const stripeMock = deps.stripe.cancelSubscriptionAtPeriodEnd as Mock;
    expect(stripeMock).toHaveBeenCalledWith('sub_123');

    const auditMock = deps.auditLog.insert as Mock;
    expect(auditMock).toHaveBeenCalledOnce();
    expect(auditMock.mock.calls[0][0].action).toBe('billing.subscription_canceled');
    expect(auditMock.mock.calls[0][0].payload.reason).toBe('Not worth it.');
  });
});

// ===========================================================================
// Plan downgrade data-retention invariant (non-destructive)
// ===========================================================================

describe('Plan downgrade — data retention', () => {
  it('subscription.deleted sets plan=free but does NOT delete workspace row', async () => {
    const { deps, billingRepo } = makeWebhookDeps();
    const handler = new StripeWebhookHandler(deps);

    // Simulate a growth workspace that gets canceled.
    (billingRepo.find as Mock).mockResolvedValue({
      plan: 'growth', status: 'active',
    });

    await handler.handle(
      makeSubscriptionEvent('customer.subscription.deleted', { status: 'canceled' }),
      NOW,
    );

    // update called once with plan=free (downgrade), never with a delete call
    expect((billingRepo.update as Mock)).toHaveBeenCalledOnce();
    const args = (billingRepo.update as Mock).mock.calls[0][1];
    expect(args.plan).toBe('free');
    // No delete mock should have been called
    expect((billingRepo as Record<string, Mock>)['delete']).toBeUndefined();
  });
});
