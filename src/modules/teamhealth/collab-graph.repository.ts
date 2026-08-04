/**
 * collab-graph.repository.ts — Module 15.2 Collaboration Graph data access.
 *
 * Three read methods, two write methods:
 *
 *   computeRawEdgesForWeek   — runs the detection query against pr_reviews
 *                               for a given period_start (used by the worker).
 *   upsertEdge               — idempotent ON CONFLICT upsert (worker path).
 *   findEdgesForPeriod       — range read joining users for full_name
 *                               (controller path; returns raw names — consent
 *                               projection happens in the service layer,
 *                               Rules §4.10.1 compute/read split).
 *   findDensityForPeriod     — aggregate density fallback for Free plan.
 *   findWorkspacePseudonymise — reads workspace_flags.pseudonymise_names.
 *
 * Rules §7.8 — repositories map SQL rows to domain types, no business logic.
 * Rules §5.2.6 — no SELECT *; all columns listed explicitly.
 */

import { readFileSync } from 'node:fs';
import { join }        from 'node:path';
import type { DatabaseClient } from '../../shared/db/types.js';
import type { WorkspaceId }   from '../../shared/types/branded.js';

const SQL_DIR = join(new URL('.', import.meta.url).pathname, '../../../sql/teamhealth');

function sql(name: string): string {
  return readFileSync(join(SQL_DIR, name), 'utf8');
}

// ---------------------------------------------------------------------------
// Row types (raw from DB — names NOT yet consent-projected)
// ---------------------------------------------------------------------------

export interface RawEdgeRow {
  reviewer_membership_id:     string;
  author_membership_id:       string;
  review_count:               number;
  avg_review_response_seconds: number | null;
}

export interface EdgeWithNamesRow extends RawEdgeRow {
  reviewer_full_name: string;
  author_full_name:   string;
}

export interface DensityRow {
  avg_collaboration_density: number | null;
  weeks_in_range:            number;
}

// ---------------------------------------------------------------------------
// Repository
// ---------------------------------------------------------------------------

export class CollabGraphRepository {
  constructor(private readonly db: DatabaseClient) {}

  /**
   * Computes raw (reviewer, author) edge aggregates from pr_reviews for one
   * ISO week.  Called by the worker before upserting.
   *
   * @example
   * const edges = await repo.computeRawEdgesForWeek(wsId, '2026-07-07');
   */
  async computeRawEdgesForWeek(
    workspaceId: WorkspaceId,
    periodStart: string,
    client: DatabaseClient = this.db,
  ): Promise<RawEdgeRow[]> {
    const { rows } = await client.query<RawEdgeRow>(
      sql('compute_collab_edges_for_week.sql'),
      [workspaceId, periodStart],
    );
    return rows;
  }

  /**
   * Idempotent upsert of one edge row (worker path, called per raw edge).
   */
  async upsertEdge(
    workspaceId:              WorkspaceId,
    periodStart:              string,
    reviewerMembershipId:     string,
    authorMembershipId:       string,
    reviewCount:              number,
    avgReviewResponseSeconds: number | null,
    client: DatabaseClient = this.db,
  ): Promise<void> {
    await client.query(
      sql('upsert_collab_edge.sql'),
      [
        workspaceId,
        periodStart,
        reviewerMembershipId,
        authorMembershipId,
        reviewCount,
        avgReviewResponseSeconds ?? null,
      ],
    );
  }

  /**
   * Returns all edges for the workspace across a date range, including
   * full_name from users (raw — service applies ConsentGuard projection).
   *
   * from/to are ISO 'YYYY-MM-DD' Monday dates (period_start values).
   *
   * @example
   * const rows = await repo.findEdgesForPeriod(wsId, '2026-06-09', '2026-07-07');
   */
  async findEdgesForPeriod(
    workspaceId: WorkspaceId,
    from:        string,
    to:          string,
    client: DatabaseClient = this.db,
  ): Promise<EdgeWithNamesRow[]> {
    const { rows } = await client.query<EdgeWithNamesRow>(
      sql('select_collab_edges_for_period.sql'),
      [workspaceId, from, to],
    );
    return rows;
  }

  /**
   * Free-plan fallback: returns avg collaboration_density from team_aggregates
   * for the requested date range.
   */
  async findDensityForPeriod(
    workspaceId: WorkspaceId,
    from:        string,
    to:          string,
    client: DatabaseClient = this.db,
  ): Promise<DensityRow> {
    const { rows } = await client.query<DensityRow>(
      sql('select_collab_density_for_free_plan.sql'),
      [workspaceId, from, to],
    );
    return rows[0] ?? { avg_collaboration_density: null, weeks_in_range: 0 };
  }

  /**
   * Reads workspace_flags.pseudonymise_names for the workspace.
   * Returns false when no flags row exists (safe default).
   */
  async findWorkspacePseudonymise(
    workspaceId: WorkspaceId,
    client: DatabaseClient = this.db,
  ): Promise<boolean> {
    const { rows } = await client.query<{ pseudonymise_names: boolean }>(
      `SELECT pseudonymise_names
       FROM workspace_flags
       WHERE workspace_id = $1::uuid`,
      [workspaceId],
    );
    return rows[0]?.pseudonymise_names ?? false;
  }
}
