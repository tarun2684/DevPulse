/**
 * Plan capability map — Module 12.1 (PRD §12.1).
 *
 * Plans are code-level constants, NOT a database table (per spec).
 * The single source of truth for what each plan permits.
 *
 * Rules §8.4.8: Plan-limit errors return FEATURE_NOT_IN_PLAN with
 * details.requiredCapability, details.currentPlan, details.upgradeTo.
 *
 * Import this module anywhere you need to:
 *   - Check whether a plan has a capability  → hasCapability()
 *   - Get the plan capability map for the public API → PLAN_DEFINITIONS
 *   - Find the next upgrade tier              → nextPlan()
 */

import type { Plan } from '../../shared/billing/plan-limits.js';

// ---------------------------------------------------------------------------
// Capability types
// ---------------------------------------------------------------------------

/**
 * The ai_insights capability has three tiers:
 *   'none'      — no AI insights (Free)
 *   'team_only' — team-level insights only (Starter)
 *   'full'      — all insight types including individual/developer (Growth)
 */
export type AiInsightsTier = 'none' | 'team_only' | 'full';

/**
 * The weekly_digest capability has two tiers:
 *   'basic' — basic weekly digest only (Free)
 *   'full'  — full digest with manager summary + developer narratives (Starter, Growth)
 */
export type WeeklyDigestTier = 'basic' | 'full';

/**
 * The anomaly_detection capability has three tiers:
 *   'none'  — no anomaly detection (Free)
 *   'basic' — basic anomaly detection (Starter)
 *   'full'  — full anomaly detection (Growth)
 */
export type AnomalyDetectionTier = 'none' | 'basic' | 'full';

/**
 * Complete capability map for one plan.
 * Every field is non-optional — all capabilities are always declared.
 */
export interface PlanCapabilities {
  /** Max active developer seats (-1 = unlimited). */
  developers:            number;
  /** Max monitored repositories (-1 = unlimited). */
  repositories:          number;
  /** Daily report delivery enabled. */
  dailyReports:          boolean;
  /** Weekly digest tier. */
  weeklyDigest:          WeeklyDigestTier;
  /** AI insight tier. */
  aiInsights:            AiInsightsTier;
  /** Project pace + PR backlog forecasting (Growth only). */
  forecasting:           boolean;
  /** Anomaly detection tier. */
  anomalyDetection:      AnomalyDetectionTier;
  /** Developer personal view: personal dashboard, narratives, goals, transparency. */
  developerPersonalView: boolean;
  /** Manager natural language query interface (Growth only). */
  nlQuery:               boolean;
  /** PDF report export (Growth only). */
  pdfExport:             boolean;
  /** Scheduled CSV export (Growth only). */
  scheduledCsvExport:    boolean;
  /** AI-derived skill and focus profile (Growth only). */
  skillProfile:          boolean;
  /** Admin-configurable Commit Context Score metric weights (Growth only). */
  customMetricWeights:   boolean;
  /** Shareable read-only dashboard snapshot links (Growth only, PRD §13.4). */
  shareableSnapshots:    boolean;
  /**
   * Directed collaboration graph (PRD §15.2).
   *   false  — Free plan: aggregate density scalar only, no directed graph.
   *   true   — Starter + Growth: full directed graph with consent projection.
   */
  collaborationGraph:    boolean;
  /**
   * AI-composed team workload balance insight (PRD §15.4).
   * Growth only — uses a weekly LLM call on aggregate inputs only.
   */
  workloadBalanceInsight: boolean;
}

/** Public plan definition includes capabilities and pricing. */
export interface PlanDefinition {
  plan:         Plan;
  /** Monthly price in USD cents. Null for the free plan. */
  priceMonthlyUsdCents:  number | null;
  /**
   * Annual price in USD cents (10 months' price, 2 months free).
   * Null for the free plan.
   */
  priceAnnualUsdCents:   number | null;
  capabilities: PlanCapabilities;
}

// ---------------------------------------------------------------------------
// Plan capability constants (PRD §12.1)
// ---------------------------------------------------------------------------

const FREE_CAPABILITIES: PlanCapabilities = {
  developers:            3,
  repositories:          1,
  dailyReports:          false,
  weeklyDigest:          'basic',
  aiInsights:            'none',
  forecasting:           false,
  anomalyDetection:      'none',
  developerPersonalView: false,
  nlQuery:               false,
  pdfExport:             false,
  scheduledCsvExport:    false,
  skillProfile:          false,
  customMetricWeights:   false,
  shareableSnapshots:     false,
  collaborationGraph:     false,
  workloadBalanceInsight: false,
};

const STARTER_CAPABILITIES: PlanCapabilities = {
  developers:            10,
  repositories:          -1,      // unlimited
  dailyReports:          true,
  weeklyDigest:          'full',
  aiInsights:            'team_only',
  forecasting:           false,
  anomalyDetection:      'basic',
  developerPersonalView: false,
  nlQuery:               false,
  pdfExport:             false,
  scheduledCsvExport:    false,
  skillProfile:          false,
  customMetricWeights:   false,
  shareableSnapshots:     false,
  collaborationGraph:     true,
  workloadBalanceInsight: false,
};

const GROWTH_CAPABILITIES: PlanCapabilities = {
  developers:            20,
  repositories:          -1,      // unlimited
  dailyReports:          true,
  weeklyDigest:          'full',
  aiInsights:            'full',
  forecasting:           true,
  anomalyDetection:      'full',
  developerPersonalView: true,
  nlQuery:               true,
  pdfExport:             true,
  scheduledCsvExport:    true,
  skillProfile:          true,
  customMetricWeights:   true,
  shareableSnapshots:     true,
  collaborationGraph:     true,
  workloadBalanceInsight: true,
};

/**
 * Complete plan definitions with pricing.
 * Starter: $29/month → $290/year (10 months).
 * Growth:  $59/month → $590/year (10 months).
 */
export const PLAN_DEFINITIONS: Record<Plan, PlanDefinition> = {
  free: {
    plan:                  'free',
    priceMonthlyUsdCents:  null,
    priceAnnualUsdCents:   null,
    capabilities:          FREE_CAPABILITIES,
  },
  starter: {
    plan:                  'starter',
    priceMonthlyUsdCents:  2900,   // $29/month
    priceAnnualUsdCents:   29000,  // $290/year (10 months × $29)
    capabilities:          STARTER_CAPABILITIES,
  },
  growth: {
    plan:                  'growth',
    priceMonthlyUsdCents:  5900,   // $59/month
    priceAnnualUsdCents:   59000,  // $590/year (10 months × $59)
    capabilities:          GROWTH_CAPABILITIES,
  },
} as const;

/** Ordered plan tiers, lowest to highest. */
const PLAN_ORDER: Plan[] = ['free', 'starter', 'growth'];

/**
 * Returns the next upgrade tier, or null if already on the highest plan.
 *
 * @example
 * nextPlan('free')    // => 'starter'
 * nextPlan('starter') // => 'growth'
 * nextPlan('growth')  // => null
 */
export function nextPlan(plan: Plan): Plan | null {
  const idx = PLAN_ORDER.indexOf(plan);
  return idx >= 0 && idx < PLAN_ORDER.length - 1
    ? (PLAN_ORDER[idx + 1] ?? null)
    : null;
}

/**
 * Returns the capabilities object for the given plan.
 *
 * @example
 * getCapabilities('starter') // => STARTER_CAPABILITIES
 */
export function getCapabilities(plan: Plan): PlanCapabilities {
  return PLAN_DEFINITIONS[plan].capabilities;
}

// ---------------------------------------------------------------------------
// Boolean capability gate
// ---------------------------------------------------------------------------

/**
 * Keys of PlanCapabilities that are boolean (can be directly gate-checked).
 */
export type BooleanCapabilityKey = {
  [K in keyof PlanCapabilities]: PlanCapabilities[K] extends boolean ? K : never;
}[keyof PlanCapabilities];

/**
 * Keys of PlanCapabilities that are tiered strings
 * (aiInsights, weeklyDigest, anomalyDetection).
 */
export type TieredCapabilityKey = {
  [K in keyof PlanCapabilities]: PlanCapabilities[K] extends string ? K : never;
}[keyof PlanCapabilities];

/**
 * Checks whether a plan has a capability enabled.
 *
 * For boolean capabilities: checks the boolean value.
 * For tiered capabilities: checks that the plan's tier is exactly the given value.
 *
 * Used by PlanGuard middleware — do not call directly in feature code.
 *
 * @example
 * // Boolean gate
 * hasCapability('growth', 'nlQuery')          // => true
 * hasCapability('starter', 'nlQuery')         // => false
 *
 * @example
 * // Tiered gate — checks exact tier value
 * hasCapability('starter', 'aiInsights', 'team_only')  // => true
 * hasCapability('growth',  'aiInsights', 'team_only')  // => false (growth has 'full')
 * hasCapability('growth',  'aiInsights', 'full')       // => true
 */
export function hasCapability(
  plan:       Plan,
  capability: keyof PlanCapabilities,
  tierValue?: string,
): boolean {
  const caps = getCapabilities(plan);
  const value = caps[capability];

  if (typeof value === 'boolean') {
    return value;
  }

  if (typeof value === 'number') {
    // developers / repositories — -1 means unlimited (always allowed)
    return value === -1 || value > 0;
  }

  // Tiered string capability — the plan's tier must be at least the required tier.
  if (tierValue !== undefined) {
    const planRank     = TIER_RANK[value as string] ?? -1;
    const requiredRank = TIER_RANK[tierValue] ?? -1;
    return planRank >= requiredRank;
  }

  // Tiered capability without a specific tier — check it's not 'none'
  return value !== 'none';
}

/**
 * Ordering for tiered string capabilities, low → high.
 * Shared across AiInsightsTier, WeeklyDigestTier, and AnomalyDetectionTier —
 * the tier names across these types don't collide, so one map suffices.
 */
const TIER_RANK: Record<string, number> = {
  none:      0,
  basic:     1,
  team_only: 1,
  full:      2,
};
