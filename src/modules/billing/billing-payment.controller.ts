/**
 * billing-payment.controller.ts — HTTP handlers for Module 12.4 Payment.
 *
 * Endpoints:
 *   POST /api/v1/workspaces/:workspaceId/subscription/checkout
 *   POST /api/v1/workspaces/:workspaceId/subscription/portal
 *   POST /api/v1/workspaces/:workspaceId/subscription/cancel
 *   GET  /api/v1/workspaces/:workspaceId/invoices
 *   POST /api/v1/stripe/webhook
 *
 * Rules:
 *   §7.5 — no business logic; delegates to StripeService and InvoiceRepository.
 *   §11.5.1 — raw card data never accepted; Checkout / Portal only.
 *   §8.5.2 — webhook signature verified BEFORE any side effect.
 *   §5.4.3 — Stripe API calls outside DB transactions (handled in StripeService).
 *   §13.8  — audit log in same TX as action (handled in StripeService).
 *
 * Input is validated with Zod before touching any service/repo.
 * Errors surface as AppError with stable error codes → mapped to HTTP status
 * by the global error handler (src/shared/http/error-handler.ts).
 */

import type { Request, Response, NextFunction } from 'express';
import { z }                                     from 'zod';
import type { StripeService }                    from './stripe.service.js';
import type { InvoiceRepository }                from './invoice.repository.js';
import type { StripeWebhookHandler }             from './stripe-webhook.handler.js';
import { AppError }                              from '../../shared/errors/codes.js';
import type { WorkspaceId }                      from '../../shared/types/branded.js';

// ---------------------------------------------------------------------------
// Zod schemas
// ---------------------------------------------------------------------------

/**
 * @example
 * POST /api/v1/workspaces/:workspaceId/subscription/checkout
 * { "plan": "starter", "billingInterval": "monthly" }
 */
const CheckoutBodySchema = z.object({
  plan:            z.enum(['starter', 'growth']),
  billingInterval: z.enum(['monthly', 'annual']),
});

/**
 * @example
 * POST /api/v1/workspaces/:workspaceId/subscription/cancel
 * { "reason": "Too expensive" }
 */
const CancelBodySchema = z.object({
  reason: z.string().max(500).nullable().optional(),
});

/**
 * @example
 * GET /api/v1/workspaces/:workspaceId/invoices?cursor=2024-01-15T00:00:00.000Z&limit=25
 */
const InvoicesQuerySchema = z.object({
  cursor: z.string().datetime({ offset: true }).optional(),
  limit:  z.coerce.number().int().min(1).max(100).default(25),
});

// ---------------------------------------------------------------------------
// Controller
// ---------------------------------------------------------------------------

export interface BillingPaymentControllerDeps {
  stripeService: StripeService;
  invoiceRepo:   InvoiceRepository;
  webhookHandler: StripeWebhookHandler;
}

export class BillingPaymentController {
  constructor(private readonly deps: BillingPaymentControllerDeps) {}

  // ── POST /subscription/checkout ───────────────────────────────────────────

  /**
   * Creates a Stripe Checkout Session and returns a hosted URL.
   * The client must redirect the browser (or open a new tab) to checkoutUrl.
   * Raw card data never touches our server.
   *
   * @example
   * // Request
   * POST /api/v1/workspaces/ws_xxx/subscription/checkout
   * { "plan": "growth", "billingInterval": "annual" }
   *
   * // Response 200
   * { "checkoutUrl": "https://checkout.stripe.com/pay/cs_live_..." }
   *
   * // Error 409 STRIPE_ALREADY_SUBSCRIBED — workspace already has an active sub
   * // Error 502 STRIPE_API_ERROR — Stripe SDK call failed
   */
  initiateCheckout = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const parsed = CheckoutBodySchema.safeParse(req.body);
      if (!parsed.success) {
        throw new AppError('VALIDATION_ERROR', { errors: parsed.error.flatten() });
      }
      const { plan, billingInterval } = parsed.data;

      const workspaceId = req.params['workspaceId'] as WorkspaceId;
      const actorUserId = req.user!.id;

      const { checkoutUrl } = await this.deps.stripeService.createCheckoutSession(
        workspaceId,
        actorUserId,
        plan,
        billingInterval,
      );

      res.status(200).json({ checkoutUrl });
    } catch (err) {
      next(err);
    }
  };

  // ── POST /subscription/portal ─────────────────────────────────────────────

  /**
   * Creates a Stripe Customer Portal session and returns a hosted URL.
   * Workspace must have a Stripe customer ID (i.e., must have subscribed at
   * least once). Portal allows self-serve card updates, invoice downloads,
   * and plan cancellation.
   *
   * @example
   * // Request
   * POST /api/v1/workspaces/ws_xxx/subscription/portal
   *
   * // Response 200
   * { "portalUrl": "https://billing.stripe.com/session/bps_live_..." }
   *
   * // Error 409 STRIPE_NO_CUSTOMER — workspace never subscribed
   * // Error 502 STRIPE_API_ERROR — Stripe SDK call failed
   */
  openPortal = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const workspaceId = req.params['workspaceId'] as WorkspaceId;
      const actorUserId = req.user!.id;

      const { portalUrl } = await this.deps.stripeService.createPortalSession(
        workspaceId,
        actorUserId,
      );

      res.status(200).json({ portalUrl });
    } catch (err) {
      next(err);
    }
  };

  // ── POST /subscription/cancel ─────────────────────────────────────────────

  /**
   * Schedules cancellation of the workspace subscription at period end.
   * Access continues until current_period_end; actual downgrade happens via
   * the customer.subscription.deleted webhook event.
   *
   * @example
   * // Request
   * POST /api/v1/workspaces/ws_xxx/subscription/cancel
   * { "reason": "Team too small to justify the cost" }
   *
   * // Response 204 — no body
   *
   * // Error 409 STRIPE_NO_CUSTOMER — no active subscription
   * // Error 502 STRIPE_API_ERROR — Stripe SDK call failed
   */
  cancelSubscription = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const parsed = CancelBodySchema.safeParse(req.body);
      if (!parsed.success) {
        throw new AppError('VALIDATION_ERROR', { errors: parsed.error.flatten() });
      }

      const workspaceId = req.params['workspaceId'] as WorkspaceId;
      const actorUserId = req.user!.id;
      const reason      = parsed.data.reason ?? null;

      await this.deps.stripeService.cancelSubscription(workspaceId, actorUserId, reason);

      res.sendStatus(204);
    } catch (err) {
      next(err);
    }
  };

  // ── GET /invoices ─────────────────────────────────────────────────────────

  /**
   * Returns a cursor-paginated list of invoices for the workspace.
   * Sorted by issued_at DESC. Pass `cursor` = issued_at of the last item to
   * get the next page. Page size capped at 100.
   *
   * @example
   * // Request
   * GET /api/v1/workspaces/ws_xxx/invoices?limit=25
   *
   * // Response 200
   * {
   *   "invoices": [
   *     {
   *       "id": "uuid",
   *       "stripeInvoiceId": "in_xxx",
   *       "amountCents": 5900,
   *       "currency": "usd",
   *       "status": "paid",
   *       "hostedInvoiceUrl": "https://invoice.stripe.com/...",
   *       "pdfUrl": null,
   *       "issuedAt": "2024-01-01T00:00:00.000Z",
   *       "paidAt": "2024-01-01T00:05:00.000Z"
   *     }
   *   ],
   *   "nextCursor": "2024-01-01T00:00:00.000Z"
   * }
   */
  listInvoices = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const parsed = InvoicesQuerySchema.safeParse(req.query);
      if (!parsed.success) {
        throw new AppError('VALIDATION_ERROR', { errors: parsed.error.flatten() });
      }

      const workspaceId = req.params['workspaceId'] as WorkspaceId;
      const cursor      = parsed.data.cursor ? new Date(parsed.data.cursor) : null;
      const limit       = parsed.data.limit;

      const rows = await this.deps.invoiceRepo.list(workspaceId, cursor, limit);

      const invoices = rows.map((r) => ({
        id:               r.id,
        stripeInvoiceId:  r.stripe_invoice_id,
        amountCents:      Number(r.amount_cents),
        currency:         r.currency,
        status:           r.status,
        hostedInvoiceUrl: r.hosted_invoice_url,
        pdfUrl:           r.pdf_url,
        issuedAt:         r.issued_at.toISOString(),
        paidAt:           r.paid_at?.toISOString() ?? null,
      }));

      const nextCursor = rows.length === limit
        ? rows[rows.length - 1]!.issued_at.toISOString()
        : null;

      res.status(200).json({ invoices, nextCursor });
    } catch (err) {
      next(err);
    }
  };

  // ── POST /stripe/webhook ──────────────────────────────────────────────────

  /**
   * Stripe webhook receiver.
   *
   * Security (Rules §8.5.2 / §11.5.1):
   *   1. Raw body preserved by express.raw() middleware on this route.
   *   2. Stripe-Signature header verified BEFORE any side effect.
   *   3. Returns 401 on invalid signature.
   *   4. Returns 200 on replay (idempotent).
   *   5. Returns 500 on handler error → Stripe retries (exponential backoff).
   *
   * @example
   * // Stripe sends:
   * POST /api/v1/stripe/webhook
   * Stripe-Signature: t=...,v1=...
   * <raw body>
   *
   * // Response 200 — event accepted (handled or replay)
   * // Response 401 — invalid signature
   * // Response 500 — handler error, Stripe will retry
   */
  receiveWebhook = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    const signature = req.headers['stripe-signature'];
    if (!signature || typeof signature !== 'string') {
      res.status(401).json({ code: 'STRIPE_SIGNATURE_INVALID', message: 'Missing Stripe-Signature header.' });
      return;
    }

    // req.body must be the raw Buffer — express.raw() must wrap this route.
    const rawBody = req.body as Buffer;
    if (!Buffer.isBuffer(rawBody)) {
      res.status(400).json({ code: 'VALIDATION_ERROR', message: 'Raw body required.' });
      return;
    }

    let event;
    try {
      event = this.deps.stripeService.constructWebhookEvent(rawBody, signature);
    } catch (err) {
      // AppError STRIPE_SIGNATURE_INVALID → 401
      res.status(401).json({ code: 'STRIPE_SIGNATURE_INVALID', message: 'Invalid Stripe webhook signature.' });
      return;
    }

    try {
      await this.deps.webhookHandler.handle(event, new Date());
      res.sendStatus(200);
    } catch (err) {
      // Rethrow so express error handler returns 500 → Stripe retries.
      next(err);
    }
  };
}
