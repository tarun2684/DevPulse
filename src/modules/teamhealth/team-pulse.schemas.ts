/**
 * Zod schemas for Module 15.1 — Team Pulse Dashboard.
 *
 * All data on this surface is inherently aggregate (no developer names,
 * no individual identifiers). The Consent Guard (Rules §4) does NOT apply.
 * Visibility is RBAC-only: admin + manager + developer (all workspace roles).
 *
 * No plan gate — Team Pulse is available on all plans (Free / Starter / Growth)
 * per PRD §15.1. Individual-level insights are plan-gated; team-level are not.
 */

import { z } from 'zod';

// ---------------------------------------------------------------------------
// Shared value schemas
// ---------------------------------------------------------------------------

export const EnergyBandSchema = z.enum(['low', 'moderate', 'high', 'very_high']);
export type EnergyBand = z.infer<typeof EnergyBandSchema>;

export const WipGrowthDirectionSchema = z.enum(['growing', 'stable', 'shrinking']);
export type WipGrowthDirection = z.infer<typeof WipGrowthDirectionSchema>;

// ---------------------------------------------------------------------------
// GET /api/v1/teamhealth/pulse — query params
// ---------------------------------------------------------------------------

/**
 * @example last 8 weeks of team pulse
 * GET /api/v1/teamhealth/pulse?workspaceId=ws-uuid&from=2026-05-18&to=2026-07-13
 *
 * @example single week
 * GET /api/v1/teamhealth/pulse?workspaceId=ws-uuid&from=2026-07-07&to=2026-07-13
 */
export const TeamPulseQuerySchema = z.object({
  workspaceId: z.string().uuid(),
  /**
   * Inclusive start date in YYYY-MM-DD (workspace-local calendar date).
   * The service snaps this to the Monday of the containing ISO week,
   * so passing any day of the week will return that week's snapshot.
   */
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'from must be YYYY-MM-DD'),
  /**
   * Inclusive end date in YYYY-MM-DD (workspace-local calendar date).
   * Max range: 52 weeks (364 days) from `from`.
   */
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'to must be YYYY-MM-DD'),
}).refine(
  (q) => q.from <= q.to,
  { message: '`from` must be on or before `to`', path: ['from'] },
).refine(
  (q) => {
    const fromMs = new Date(q.from).getTime();
    const toMs   = new Date(q.to).getTime();
    const days   = (toMs - fromMs) / (1000 * 60 * 60 * 24);
    return days <= 364;
  },
  { message: 'Date range cannot exceed 52 weeks (364 days)', path: ['to'] },
);

export type TeamPulseQuery = z.infer<typeof TeamPulseQuerySchema>;

// ---------------------------------------------------------------------------
// Single snapshot response shape
// ---------------------------------------------------------------------------

/**
 * @example a high-energy week
 * {
 *   "period_start": "2026-07-07",
 *   "energy_score": 74.2,
 *   "energy_band": "high",
 *   "cycle_time_p50_seconds": 86400,
 *   "cycle_time_p90_seconds": 259200,
 *   "throughput_commits": 87,
 *   "throughput_merges": 12,
 *   "throughput_variation": 0.31,
 *   "wip_open_prs": 5,
 *   "wip_growth_direction": "stable",
 *   "computed_at": "2026-07-14T00:20:00.000Z"
 * }
 *
 * @example quiet week — no PRs merged, no WIP change
 * {
 *   "period_start": "2026-06-30",
 *   "energy_score": 22.0,
 *   "energy_band": "low",
 *   "cycle_time_p50_seconds": null,
 *   "cycle_time_p90_seconds": null,
 *   "throughput_commits": 4,
 *   "throughput_merges": 0,
 *   "throughput_variation": null,
 *   "wip_open_prs": 0,
 *   "wip_growth_direction": null,
 *   "computed_at": "2026-07-07T00:20:00.000Z"
 * }
 */
export const TeamPulseSnapshotSchema = z.object({
  /** Monday of the ISO week this snapshot covers (workspace-local date, YYYY-MM-DD). */
  period_start:            z.string(),
  /** Composite team energy score 0–100. */
  energy_score:            z.number(),
  /** Human-readable band derived from energy_score. */
  energy_band:             EnergyBandSchema,
  /** Median PR cycle time (seconds) for PRs merged in this week. Null if no merges. */
  cycle_time_p50_seconds:  z.number().int().nullable(),
  /** P90 PR cycle time (seconds). Null if no merges. */
  cycle_time_p90_seconds:  z.number().int().nullable(),
  /** Total commits across all workspace repos for the week. */
  throughput_commits:      z.number().int(),
  /** Total PRs merged for the week. */
  throughput_merges:       z.number().int(),
  /**
   * Coefficient of variation of daily commits (stddev / mean).
   * Low value = consistent daily output. Null when no commits in the week.
   */
  throughput_variation:    z.number().nullable(),
  /** Open PR count at end of the period. */
  wip_open_prs:            z.number().int(),
  /**
   * Trend direction of open PRs across the week.
   * Null when start and end WIP are both 0.
   */
  wip_growth_direction:    WipGrowthDirectionSchema.nullable(),
  /** When this snapshot was last computed by the worker. */
  computed_at:             z.string().datetime(),
});

export type TeamPulseSnapshot = z.infer<typeof TeamPulseSnapshotSchema>;

// ---------------------------------------------------------------------------
// GET /api/v1/teamhealth/pulse — response
// ---------------------------------------------------------------------------

/**
 * @example
 * {
 *   "snapshots": [
 *     { "period_start": "2026-06-30", "energy_score": 22.0, "energy_band": "low", ... },
 *     { "period_start": "2026-07-07", "energy_score": 74.2, "energy_band": "high", ... }
 *   ],
 *   "latest_summary": {
 *     "period_start": "2026-07-07",
 *     "energy_score": 74.2,
 *     "energy_band": "high",
 *     "cycle_time_p50_seconds": 86400,
 *     "cycle_time_p90_seconds": 259200,
 *     "throughput_commits": 87,
 *     "throughput_merges": 12,
 *     "throughput_variation": 0.31,
 *     "wip_open_prs": 5,
 *     "wip_growth_direction": "stable",
 *     "computed_at": "2026-07-14T00:20:00.000Z"
 *   }
 * }
 */
export const TeamPulseListResponseSchema = z.object({
  /**
   * Snapshots sorted period_start ASC (oldest → newest) for charting.
   * Empty array when no snapshots exist in the requested range.
   */
  snapshots:      z.array(TeamPulseSnapshotSchema),
  /**
   * The most recent snapshot in the result set, lifted for easy hero-card
   * rendering. Null when snapshots is empty.
   */
  latest_summary: TeamPulseSnapshotSchema.nullable(),
});

export type TeamPulseListResponse = z.infer<typeof TeamPulseListResponseSchema>;
