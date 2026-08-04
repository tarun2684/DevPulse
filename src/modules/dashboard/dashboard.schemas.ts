/**
 * dashboard.schemas.ts
 * PRD §7.1 — KPI Dashboard shell: Zod validation schemas.
 *
 * All date/filter/view params for GET /api/v1/dashboard/meta are validated
 * here. Rules:
 *   - date_from and date_to are ISO dates (YYYY-MM-DD).
 *   - date_to >= date_from (cross-field constraint in schema, Rules §8.3.4).
 *   - Max range is 365 days.
 *   - Range cannot start before the workspace's data retention boundary
 *     (enforced in DashboardService using workspace retention_months).
 *   - view ∈ { 'team', 'individual', 'project' }.
 *   - Array filters are optional, each element a UUID.
 *
 * The "predefined range" shorthand (today / last_7_days / last_30_days) is
 * accepted as a convenience query param and resolved to concrete dates by
 * DashboardService before validation of the resolved dates.
 *
 * @example
 * // Parsed from GET /api/v1/dashboard/meta?view=team&preset=last_7_days
 * const params = DashboardQuerySchema.parse(req.query);
 */

import { z } from 'zod';

// ---------------------------------------------------------------------------
// Date helpers
// ---------------------------------------------------------------------------

/** ISO date string YYYY-MM-DD */
const IsoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Must be YYYY-MM-DD')
  .refine((s) => !isNaN(Date.parse(s)), { message: 'Invalid date' });

/** Maximum allowed date range span (inclusive). */
export const MAX_RANGE_DAYS = 365;

// ---------------------------------------------------------------------------
// View toggle
// ---------------------------------------------------------------------------

export const DASHBOARD_VIEWS = ['team', 'individual', 'project'] as const;

/** @example z.literal('team') | z.literal('individual') | z.literal('project') */
export const DashboardViewSchema = z.enum(DASHBOARD_VIEWS);
export type DashboardView = z.infer<typeof DashboardViewSchema>;

// ---------------------------------------------------------------------------
// Preset ranges — resolved to concrete dates by DashboardService
// ---------------------------------------------------------------------------

export const RANGE_PRESETS = ['today', 'last_7_days', 'last_30_days'] as const;
export const RangePresetSchema = z.enum(RANGE_PRESETS);
export type RangePreset = z.infer<typeof RangePresetSchema>;

// ---------------------------------------------------------------------------
// UUID array filter
// ---------------------------------------------------------------------------

const UuidArray = z
  .array(z.string().uuid())
  .max(50, 'At most 50 filter values per dimension')
  .default([]);

// ---------------------------------------------------------------------------
// Dashboard query schema
// ---------------------------------------------------------------------------

/**
 * Accepts EITHER a preset OR explicit date_from + date_to.
 * At most one of { preset } or { date_from, date_to } must be supplied.
 * If neither is supplied, preset defaults to 'last_7_days'.
 *
 * @example
 * DashboardQuerySchema.parse({ view: 'team', preset: 'last_30_days' })
 * DashboardQuerySchema.parse({ view: 'individual', date_from: '2026-06-01', date_to: '2026-06-15', developer_membership_id: ['uuid-1'] })
 */
export const DashboardQuerySchema = z
  .object({
    view: DashboardViewSchema.default('team'),

    /** Predefined range shorthand. Mutually exclusive with date_from/date_to. */
    preset: RangePresetSchema.optional(),

    /** Explicit range start (inclusive). Requires date_to. */
    date_from: IsoDate.optional(),

    /** Explicit range end (inclusive). Requires date_from. */
    date_to: IsoDate.optional(),

    /** Filter by project(s). */
    project_id: UuidArray,

    /** Filter by individual developer membership(s). */
    developer_membership_id: UuidArray,

    /** Filter by repository/repositories. */
    repository_id: UuidArray,
  })
  .refine(
    (d) => {
      // Either preset or explicit dates — not both.
      const hasPreset    = d.preset !== undefined;
      const hasExplicit  = d.date_from !== undefined || d.date_to !== undefined;
      return !(hasPreset && hasExplicit);
    },
    { message: 'Provide either preset or date_from/date_to, not both' },
  )
  .refine(
    (d) => {
      // If one explicit date is given, both must be.
      const onlyFrom = d.date_from !== undefined && d.date_to === undefined;
      const onlyTo   = d.date_to   !== undefined && d.date_from === undefined;
      return !onlyFrom && !onlyTo;
    },
    { message: 'date_from and date_to must be provided together' },
  )
  .refine(
    (d) => {
      if (!d.date_from || !d.date_to) return true;
      return d.date_to >= d.date_from;
    },
    { message: 'date_to must be >= date_from' },
  )
  .refine(
    (d) => {
      if (!d.date_from || !d.date_to) return true;
      const fromMs  = Date.parse(d.date_from);
      const toMs    = Date.parse(d.date_to);
      const days    = (toMs - fromMs) / 86_400_000;
      return days <= MAX_RANGE_DAYS;
    },
    { message: `Date range cannot exceed ${MAX_RANGE_DAYS} days` },
  )
  .transform((d) => {
    // Default to last_7_days only when neither preset nor explicit dates given.
    if (d.preset === undefined && d.date_from === undefined && d.date_to === undefined) {
      return { ...d, preset: 'last_7_days' as const };
    }
    return d;
  });

export type DashboardQuery = z.infer<typeof DashboardQuerySchema>;

// ---------------------------------------------------------------------------
// Resolved params (after preset expansion + retention check in the service)
// ---------------------------------------------------------------------------

/**
 * Fully resolved dashboard params ready for downstream services.
 * Produced by DashboardService.resolveParams().
 */
export interface ResolvedDashboardParams {
  view:               DashboardView;
  dateFrom:           string;   // YYYY-MM-DD
  dateTo:             string;   // YYYY-MM-DD
  projectIds:         string[];
  membershipIds:      string[];
  repositoryIds:      string[];
  consentFingerprint: string;
}
