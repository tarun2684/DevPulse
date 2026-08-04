/**
 * project-kpis.schemas.ts
 * PRD §7.4 — Project KPI Dashboard: Zod validation + response types.
 *
 * GET /workspaces/:workspaceId/dashboard/project/:projectId
 *   Query: from, to (ISO dates, required)
 *   - Max 365 days. from <= to enforced.
 *   - No preset shorthand — explicit dates only on this endpoint.
 *
 * Consent treatment for contributor-level fields:
 *   contributor_activity_chart stacks + lines_changed_by_contributor:
 *     - developers with ConsentDecision='full' → named stack/row
 *     - developers with ConsentDecision='aggregate_only' or 'blocked'
 *       → rolled into a synthetic "other" entry (no membership_id)
 *   non_consented_contributor_count tells the frontend how many contributors
 *   are hidden in the "Other contributors" band.
 *
 * open_pr_aging_list:
 *   - author_name present for 'full' contributors
 *   - author_name = null for 'aggregate_only'/'blocked' authors
 *   - author_membership_id is NEVER returned in the response
 */

import { z } from 'zod';
import type { INTENT_KEYS } from './team-kpis.schemas.js';

// ---------------------------------------------------------------------------
// Shared date helpers (same pattern as team-kpis.schemas.ts)
// ---------------------------------------------------------------------------

const IsoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Must be YYYY-MM-DD')
  .refine((s) => !isNaN(Date.parse(s)), { message: 'Invalid date' });

export const PROJECT_KPI_MAX_RANGE_DAYS = 365;

// ---------------------------------------------------------------------------
// Query schema
// ---------------------------------------------------------------------------

/**
 * @example
 * ProjectKpiQuerySchema.parse({ from: '2026-06-01', to: '2026-06-18' })
 */
export const ProjectKpiQuerySchema = z
  .object({
    from: IsoDate,
    to:   IsoDate,
  })
  .refine((d) => d.to >= d.from, { message: 'to must be >= from' })
  .refine(
    (d) => {
      const days = (Date.parse(d.to) - Date.parse(d.from)) / 86_400_000;
      return days <= PROJECT_KPI_MAX_RANGE_DAYS;
    },
    { message: `Date range cannot exceed ${PROJECT_KPI_MAX_RANGE_DAYS} days` },
  );

export type ProjectKpiQuery = z.infer<typeof ProjectKpiQuerySchema>;

// ---------------------------------------------------------------------------
// Chart data points
// ---------------------------------------------------------------------------

/** One data point in the commit velocity bar chart. */
export interface CommitVelocityPoint {
  /** ISO date YYYY-MM-DD */
  date:         string;
  commit_count: number;
}

/** One data point in the PR cycle time trend chart. */
export interface PrCycleTimeTrendPoint {
  /** ISO date YYYY-MM-DD */
  date:                     string;
  /** null when no PRs merged that day */
  avg_cycle_time_seconds:   number | null;
}

// ---------------------------------------------------------------------------
// Contributor activity chart (stacked bar, consent-governed)
// ---------------------------------------------------------------------------

/**
 * One day slice of the contributor activity stacked chart.
 *
 * named_stacks: one entry per consented contributor on this day.
 * other_count: total commits by non-consented contributors on this day.
 */
export interface ContributorActivityDay {
  date:          string;
  named_stacks:  Array<{ developer_name: string; commit_count: number }>;
  other_count:   number;
}

// ---------------------------------------------------------------------------
// Lines changed by contributor (consent-governed)
// ---------------------------------------------------------------------------

export interface NamedContributorLines {
  developer_name:      string;
  total_lines_changed: number;
}

export interface LinesChangedByContributor {
  /** Named contributors (consented, 'full' decision). Sorted descending. */
  named:                     NamedContributorLines[];
  /** Aggregate total for non-consented contributors. */
  other_lines_changed:       number;
  /** Count of contributors rolled into 'other'. */
  non_consented_count:       number;
}

// ---------------------------------------------------------------------------
// Open PR aging list (consent-governed author name)
// ---------------------------------------------------------------------------

export interface OpenPrAgingEntry {
  id:              string;
  title:           string;
  /** Null when author has not granted consent. */
  author_name:     string | null;
  opened_at:       string;
  age_days:        number;
}

// ---------------------------------------------------------------------------
// File change heatmap
// ---------------------------------------------------------------------------

/**
 * File change heatmap: { fileBucket: { date: lineCount } }
 * fileBucket = directory path truncated at depth 3, e.g. "src/modules/auth"
 */
export type FileChangeHeatmap = Record<string, Record<string, number>>;

// ---------------------------------------------------------------------------
// Intent distribution (same closed-key set as team KPIs)
// ---------------------------------------------------------------------------

export interface ProjectCommitIntentDistribution {
  feature:      number;
  bugfix:       number;
  refactor:     number;
  test:         number;
  docs:         number;
  chore:        number;
  unclassified: number;
}

// ---------------------------------------------------------------------------
// Full response
// ---------------------------------------------------------------------------

/**
 * Full response shape for GET /dashboard/project/:projectId.
 *
 * non_consented_contributor_count: total count of contributors whose data is
 *   rolled into "Other contributors" across the whole response.
 *   Surfaced at the top level so the frontend can render the "Other
 *   contributors" band label correctly without re-counting.
 */
export interface ProjectKpiResponse {
  project_id:  string;
  from:        string;
  to:          string;

  // Velocity
  commit_velocity_chart:       CommitVelocityPoint[];
  inactive_days_count:         number;

  // Contributor-level (consent-governed)
  contributor_activity_chart:  ContributorActivityDay[];
  lines_changed_by_contributor: LinesChangedByContributor;
  non_consented_contributor_count: number;

  // PR health
  pr_cycle_time_trend:         PrCycleTimeTrendPoint[];
  open_pr_aging_list:          OpenPrAgingEntry[];

  // Quality
  project_commit_context_score_aggregate: number | null;
  eligible_ccs_developer_count:           number;

  // Intent
  commit_intent_distribution:  ProjectCommitIntentDistribution;

  // File heatmap
  file_change_heatmap:         FileChangeHeatmap;
}
