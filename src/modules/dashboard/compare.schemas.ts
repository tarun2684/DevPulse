/**
 * compare.schemas.ts
 * PRD §7.5 — Comparative Views: Zod schemas and TypeScript interfaces.
 *
 * Three comparison endpoints:
 *   /compare/developers  — 2–5 developers side-by-side (consent required for all)
 *   /compare/projects    — 2–3 projects side-by-side (no individual consent)
 *   /compare/periods     — same subject across two date ranges
 *
 * All metrics normalised to working days (workspace.working_days + holiday_calendar).
 */

import { z } from 'zod';

// ---------------------------------------------------------------------------
// Shared primitives
// ---------------------------------------------------------------------------

const IsoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Must be YYYY-MM-DD format');

/** Up to 365 days inclusive. */
const DateRange = z
  .object({ from: IsoDate, to: IsoDate })
  .refine((d) => d.to >= d.from, { message: 'to must be on or after from', path: ['to'] })
  .refine(
    (d) => {
      const days = (new Date(d.to).getTime() - new Date(d.from).getTime()) / 86_400_000;
      return days <= 365;
    },
    { message: 'Date range must not exceed 365 days', path: ['to'] },
  );

/** Comma-separated UUID list coerced to an array (query string arrives as one string). */
function csvUuids(min: number, max: number, label: string) {
  return z
    .string()
    .transform((s) => s.split(',').map((v) => v.trim()).filter(Boolean))
    .pipe(
      z
        .array(z.string().uuid(`Each ${label} id must be a valid UUID`))
        .min(min, `At least ${min} ${label}s required`)
        .max(max, `At most ${max} ${label}s allowed`),
    );
}

// ---------------------------------------------------------------------------
// /compare/developers
// ---------------------------------------------------------------------------

/**
 * Query params for GET /compare/developers
 *
 * @example
 * { ids: "mid-001,mid-002,mid-003", from: "2026-06-01", to: "2026-06-18" }
 */
export const CompareDevelopersQuerySchema = z
  .object({
    ids:  csvUuids(2, 5, 'developer'),
    from: IsoDate,
    to:   IsoDate,
  })
  .refine((d) => d.to >= d.from, { message: 'to must be on or after from', path: ['to'] })
  .refine(
    (d) => {
      const days = (new Date(d.to).getTime() - new Date(d.from).getTime()) / 86_400_000;
      return days <= 365;
    },
    { message: 'Date range must not exceed 365 days', path: ['to'] },
  );

export type CompareDevelopersQuery = z.infer<typeof CompareDevelopersQuerySchema>;

// ---------------------------------------------------------------------------
// /compare/projects
// ---------------------------------------------------------------------------

/**
 * Query params for GET /compare/projects
 *
 * @example
 * { ids: "proj-001,proj-002", from: "2026-06-01", to: "2026-06-18" }
 */
export const CompareProjectsQuerySchema = z
  .object({
    ids:  csvUuids(2, 3, 'project'),
    from: IsoDate,
    to:   IsoDate,
  })
  .refine((d) => d.to >= d.from, { message: 'to must be on or after from', path: ['to'] })
  .refine(
    (d) => {
      const days = (new Date(d.to).getTime() - new Date(d.from).getTime()) / 86_400_000;
      return days <= 365;
    },
    { message: 'Date range must not exceed 365 days', path: ['to'] },
  );

export type CompareProjectsQuery = z.infer<typeof CompareProjectsQuerySchema>;

// ---------------------------------------------------------------------------
// /compare/periods
// ---------------------------------------------------------------------------

/**
 * Query params for GET /compare/periods
 *
 * @example
 * {
 *   subjectType: "developer",
 *   subjectId: "mid-001",
 *   rangeA: "2026-05-01/2026-05-31",
 *   rangeB: "2026-06-01/2026-06-18"
 * }
 */
export const ComparePeriodsQuerySchema = z
  .object({
    subjectType: z.enum(['developer', 'project']),
    subjectId:   z.string().uuid('subjectId must be a valid UUID'),
    /**
     * ISO range in YYYY-MM-DD/YYYY-MM-DD format.
     * Split on '/' to get from/to.
     */
    rangeA: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}\/\d{4}-\d{2}-\d{2}$/, 'rangeA must be YYYY-MM-DD/YYYY-MM-DD'),
    rangeB: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}\/\d{4}-\d{2}-\d{2}$/, 'rangeB must be YYYY-MM-DD/YYYY-MM-DD'),
  })
  .transform((d) => {
    const [aFrom = '', aTo = ''] = d.rangeA.split('/');
    const [bFrom = '', bTo = ''] = d.rangeB.split('/');
    return { ...d, rangeA: { from: aFrom, to: aTo }, rangeB: { from: bFrom, to: bTo } };
  })
  .pipe(
    z
      .object({
        subjectType: z.enum(['developer', 'project']),
        subjectId:   z.string().uuid(),
        rangeA:      DateRange,
        rangeB:      DateRange,
      }),
  );

export type ComparePeriodsQuery = z.infer<typeof ComparePeriodsQuerySchema>;

// ---------------------------------------------------------------------------
// Response types — developer comparison
// ---------------------------------------------------------------------------

export type ConsistencyRating = 'Steady' | 'Burst' | 'Irregular';

export interface IntentDistribution {
  feature:      number;
  bugfix:       number;
  refactor:     number;
  test:         number;
  docs:         number;
  chore:        number;
  unclassified: number;
}

/** One CCS trend data point. */
export interface ScoreTrendPoint {
  date:  string;
  score: number | null;
}

/**
 * One developer's metrics card in a developer comparison.
 * All rate metrics (commits_per_working_day etc.) are normalised to the
 * working-day count for the requested range.
 */
export interface DeveloperCompareCard {
  membership_id:              string;
  developer_name:             string;
  /** Calendar days in range */
  calendar_days:              number;
  /** Working days in range (workspace.working_days minus holidays) */
  working_days:               number;
  total_commits:              number;
  commits_per_working_day:    number | null;
  total_lines_changed:        number;
  lines_per_working_day:      number | null;
  prs_opened:                 number;
  prs_merged:                 number;
  prs_per_working_day:        number | null;
  /** CCS daily values in range — null when fewer than 3 active days */
  ccs_trend:                  ScoreTrendPoint[];
  /** Average CCS across the range */
  ccs_average:                number | null;
  consistency_rating:         ConsistencyRating;
  /** consistency_score average across range (0–100) */
  consistency_score:          number | null;
  intent_distribution:        IntentDistribution;
}

export interface CompareDevelopersResponse {
  workspace_id: string;
  from:         string;
  to:           string;
  working_days: number;
  developers:   DeveloperCompareCard[];
}

// ---------------------------------------------------------------------------
// Response types — project comparison
// ---------------------------------------------------------------------------

export interface ProjectCompareCard {
  project_id:              string;
  project_name:            string;
  calendar_days:           number;
  working_days:            number;
  total_commits:           number;
  commits_per_working_day: number | null;
  total_lines_changed:     number;
  prs_opened:              number;
  prs_merged:              number;
  pr_merge_rate:           number | null;   // merged / opened; null when 0 opened
  avg_pr_cycle_time_seconds: number | null;
  active_contributors:     number;
  intent_distribution:     IntentDistribution;
}

export interface CompareProjectsResponse {
  workspace_id: string;
  from:         string;
  to:           string;
  working_days: number;
  projects:     ProjectCompareCard[];
}

// ---------------------------------------------------------------------------
// Response types — period comparison
// ---------------------------------------------------------------------------

/** Metrics for one period of a subject. */
export interface PeriodSnapshot {
  from:                    string;
  to:                      string;
  calendar_days:           number;
  working_days:            number;
  total_commits:           number;
  commits_per_working_day: number | null;
  total_lines_changed:     number;
  lines_per_working_day:   number | null;
  prs_opened:              number;
  prs_merged:              number;
  prs_per_working_day:     number | null;
  /** Null for project subjects. */
  ccs_average:             number | null;
  /** Null for project subjects. */
  consistency_rating:      ConsistencyRating | null;
  intent_distribution:     IntentDistribution;
}

export interface ComparePeriodsResponse {
  workspace_id: string;
  subject_type: 'developer' | 'project';
  subject_id:   string;
  subject_name: string;
  period_a:     PeriodSnapshot;
  period_b:     PeriodSnapshot;
}
