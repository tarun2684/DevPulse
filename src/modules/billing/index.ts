/**
 * Billing module public API — Module 12.1 (PRD §12.1).
 *
 * Exports:
 *   - BillingRepository         (data layer)
 *   - BillingService            (orchestration)
 *   - createBillingController   (controller factory)
 *   - PlanGuard                 (plan capability middleware)
 *   - requirePlanCapability     (convenience wrapper for PlanGuard)
 *   - PlanLimitCheckService     (seat + repo limit enforcement)
 *   - plans.ts exports          (capability map, helpers)
 *
 * Rules §7.4: cross-module imports go through index.ts only.
 */

export { BillingRepository }          from './billing.repository.js';
export type { SubscriptionRow, UpdateSubscriptionInput } from './billing.repository.js';

export { BillingService }             from './billing.service.js';

export { createBillingController }    from './billing.controller.js';

export { PlanGuard, requirePlanCapability } from './plan-guard.middleware.js';

export { PlanLimitCheckService }      from './plan-limit-check.service.js';
export type { LimitCheckResult }      from './plan-limit-check.service.js';

export {
  PLAN_DEFINITIONS,
  getCapabilities,
  hasCapability,
  nextPlan,
}                                     from './plans.js';
export type {
  PlanCapabilities,
  PlanDefinition,
  BooleanCapabilityKey,
  TieredCapabilityKey,
  AiInsightsTier,
  WeeklyDigestTier,
  AnomalyDetectionTier,
}                                     from './plans.js';

export {
  serializeCapabilities,
}                                     from './billing.schemas.js';
export type {
  CapabilitiesResponse,
  SubscriptionResponse,
  PlanDefinitionResponse,
  PlansResponse,
}                                     from './billing.schemas.js';

// Module 12.4 — Payment
export { StripeService }              from './stripe.service.js';
export type {
  StripeClient,
  StripeCheckoutSession,
  StripePortalSession,
  StripeCancelResult,
  StripeEventRaw,
  StripePriceIds,
  StripeServiceDeps,
}                                     from './stripe.service.js';

export { InvoiceRepository }          from './invoice.repository.js';
export type {
  InvoiceRow,
  PaymentAttemptRow,
  InsertInvoiceInput,
  InsertPaymentAttemptInput,
}                                     from './invoice.repository.js';

export { StripeWebhookRepository }    from './stripe-webhook.repository.js';

export { StripeWebhookHandler }       from './stripe-webhook.handler.js';
export type { StripeWebhookHandlerDeps } from './stripe-webhook.handler.js';

export { BillingPaymentController }   from './billing-payment.controller.js';
export type { BillingPaymentControllerDeps } from './billing-payment.controller.js';

// Module 12.2 — Trial
export { TrialService }               from './trial.service.js';
export type { TrialServiceDeps }      from './trial.service.js';

export { TrialController }            from './trial.controller.js';
export type { TrialControllerDeps }   from './trial.controller.js';

export {
  createTrialExpiryHandler,
  registerTrialExpiryJob,
  TRIAL_EXPIRY_JOB_NAME,
}                                     from './trial.worker.js';
