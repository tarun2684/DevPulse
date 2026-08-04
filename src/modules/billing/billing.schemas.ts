/**
 * Billing Zod schemas and response types — Module 12.1 (PRD §12.1).
 *
 * Shared with the web client via the monorepo for type-safe API contracts.
 * All response shapes mirror the OpenAPI spec (Rules §8.1.3 — spec is the contract).
 *
 * Rules §8.3: every request validated at controller boundary with Zod.
 */

import { z } from 'zod';
import type { Plan } from '../../shared/billing/plan-limits.js';
import type { PlanCapabilities, WeeklyDigestTier, AiInsightsTier, AnomalyDetectionTier } from './plans.js';

// ---------------------------------------------------------------------------
// Enums (string literal unions → Zod schemas)
// ---------------------------------------------------------------------------

export const PlanSchema = z.enum(['free', 'starter', 'growth']);

export const SubscriptionStatusSchema = z.enum([
  'trialing',
  'active',
  'past_due',
  'canceled',
  'grace',
]);

export const BillingIntervalSchema = z.enum(['monthly', 'annual']);

// ---------------------------------------------------------------------------
// Path-param schemas
// ---------------------------------------------------------------------------

export const WorkspaceIdParamSchema = z.object({
  workspaceId: z.string().uuid({ message: 'workspaceId must be a UUID' }),
});

// ---------------------------------------------------------------------------
// Response types
// ---------------------------------------------------------------------------

/** Capabilities object as returned in GET /subscription and GET /plans. */
export interface CapabilitiesResponse {
  developers:            number;
  repositories:          number | 'unlimited';
  dailyReports:          boolean;
  weeklyDigest:          WeeklyDigestTier;
  aiInsights:            AiInsightsTier;
  forecasting:           boolean;
  anomalyDetection:      AnomalyDetectionTier;
  developerPersonalView: boolean;
  nlQuery:               boolean;
  pdfExport:             boolean;
  scheduledCsvExport:    boolean;
  skillProfile:          boolean;
  customMetricWeights:   boolean;
  shareableSnapshots:    boolean;
}

/** GET /workspaces/:id/subscription response. */
export interface SubscriptionResponse {
  workspaceId:        string;
  plan:               Plan;
  status:             'trialing' | 'active' | 'past_due' | 'canceled' | 'grace';
  billingInterval:    'monthly' | 'annual' | null;
  trialEndsAt:        string | null;   // ISO 8601
  currentPeriodEnd:   string | null;   // ISO 8601
  capabilities:       CapabilitiesResponse;
}

/** Single plan entry in GET /plans response. */
export interface PlanDefinitionResponse {
  plan:                  Plan;
  priceMonthlyUsdCents:  number | null;
  priceAnnualUsdCents:   number | null;
  capabilities:          CapabilitiesResponse;
}

/** GET /plans response. */
export interface PlansResponse {
  plans: PlanDefinitionResponse[];
}

// ---------------------------------------------------------------------------
// Serializer helpers
// ---------------------------------------------------------------------------

/**
 * Converts a PlanCapabilities object to the API response shape.
 * Replaces -1 (unlimited) with the string 'unlimited' for clarity.
 *
 * @example
 * serializeCapabilities(getCapabilities('growth'))
 */
export function serializeCapabilities(caps: PlanCapabilities): CapabilitiesResponse {
  return {
    developers:            caps.developers === -1 ? -1 : caps.developers,
    repositories:          caps.repositories === -1 ? 'unlimited' : caps.repositories,
    dailyReports:          caps.dailyReports,
    weeklyDigest:          caps.weeklyDigest,
    aiInsights:            caps.aiInsights,
    forecasting:           caps.forecasting,
    anomalyDetection:      caps.anomalyDetection,
    developerPersonalView: caps.developerPersonalView,
    nlQuery:               caps.nlQuery,
    pdfExport:             caps.pdfExport,
    scheduledCsvExport:    caps.scheduledCsvExport,
    skillProfile:          caps.skillProfile,
    customMetricWeights:   caps.customMetricWeights,
    shareableSnapshots:    caps.shareableSnapshots,
  };
}
