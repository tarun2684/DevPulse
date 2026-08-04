/**
 * pull-request-anomaly.repository.ts — Module 8.3 PR Anomalies.
 *
 * All five PR-level anomaly types persist through the same upsert contract
 * (dedup via the partial unique index `anomalies_open_dedup_uidx`, migration
 * 0049 — originally built for Module 8.4 project anomalies, reused here
 * unchanged since the dedup key `(workspace_id, type, subject_type,
 * subject_id)` generalizes to any subject type).
 *
 * pr_stale, pr_complex, pr_merged_without_review, pr_closed_no_merge all use
 * subject_type='pull_request', subject_id=pr_id. pr_merge_conflict_detected
 * uses subject_type='project', subject_id=project_id (PRD §8.3 — project-
 * level flag, no developer named).
 *
 * `detail` for all four PR-subject types includes `author_membership_id` so
 * downstream consent lookups (notification routing, risk_flags naming) have
 * a stable reference without re-querying pull_requests.
 */

import type { DatabaseClient } from '../../shared/db/types.js';
import type { WorkspaceId } from '../../shared/types/branded.js';
import type { AnomalyType, AnomalySeverity, AnomalySubjectType, AnomalyRow } from './anomaly.repository.js';
import type { PullRequestId } from '../ingestion/normalized-events.repository.js';

export interface StalePullRequestRow {
  pr_id:                 PullRequestId;
  workspace_id:           WorkspaceId;
  project_id:             string | null; // first project this PR's repository belongs to, if any
  title:                  string;
  author_membership_id:   string | null;
  opened_at:              Date;
  age_hours:              number;
}

export class PullRequestAnomalyRepository {
  constructor(private readonly db: DatabaseClient) {}

  /**
   * Finds open PRs older than `staleHours` with ZERO review activity
   * (review_cycles = 0 — not merely "no APPROVED review"; any review
   * submission, including 'commented', already counts as activity per the
   * pull_requests.review_cycles increment in recordReviewOnPr). Joined to
   * project_repos to attach a project_id for risk_flags display context
   * (a repo may belong to zero or multiple projects — LEFT JOIN picks the
   * first, consistent with how no other check needs more than a display
   * label here).
   *
   * @example
   * const stale = await repo.findStalePullRequests(wsId, 72);
   */
  async findStalePullRequests(
    workspaceId: WorkspaceId,
    staleHours: number,
    client: DatabaseClient = this.db,
  ): Promise<StalePullRequestRow[]> {
    const { rows } = await client.query<StalePullRequestRow & { age_hours: string }>(
      `SELECT pr.id AS pr_id, pr.workspace_id, pr.title,
              pr.author_membership_id::text AS author_membership_id,
              pr.opened_at,
              (SELECT pr2.project_id::text FROM project_repos pr2 WHERE pr2.repository_id = pr.repository_id LIMIT 1) AS project_id,
              EXTRACT(EPOCH FROM (now() - pr.opened_at)) / 3600 AS age_hours
       FROM pull_requests pr
       WHERE pr.workspace_id = $1::uuid
         AND pr.state        = 'open'
         AND pr.is_draft     = FALSE
         AND pr.review_cycles = 0
         AND pr.opened_at    < now() - ($2::int * INTERVAL '1 hour')
       ORDER BY pr.opened_at ASC`,
      [workspaceId, staleHours],
    );
    return rows.map((r) => ({ ...r, age_hours: Number(r.age_hours) }));
  }

  /**
   * Idempotent upsert — INSERT ... ON CONFLICT (workspace_id, type,
   * subject_type, subject_id) DO UPDATE, reusing the partial unique index
   * from migration 0049. Returns whether this was a fresh INSERT (via the
   * `xmax = 0` Postgres convention) so the caller only re-invokes §8.5
   * routing for genuinely new events, never for a refreshed detail.
   *
   * @example
   * const { row, wasInsert } = await repo.upsertAnomaly({
   *   workspaceId, type: 'pr_stale', severity: 'warning',
   *   subjectType: 'pull_request', subjectId: prId,
   *   detail: { author_membership_id: authorId, age_hours: 96 },
   * });
   */
  async upsertAnomaly(
    input: {
      workspaceId: WorkspaceId;
      type: AnomalyType;
      severity: AnomalySeverity;
      subjectType: AnomalySubjectType;
      subjectId: string;
      detail: Record<string, unknown>;
      detectedAt?: Date;
    },
    client: DatabaseClient = this.db,
  ): Promise<{ row: AnomalyRow; wasInsert: boolean }> {
    const { rows } = await client.query<AnomalyRow & { xmax_is_zero: boolean }>(
      `INSERT INTO anomalies (workspace_id, type, severity, subject_type, subject_id, detail, detected_at)
       VALUES ($1::uuid, $2::text, $3::text, $4::text, $5::uuid, $6::jsonb, COALESCE($7::timestamptz, now()))
       ON CONFLICT (workspace_id, type, subject_type, subject_id) WHERE acknowledged = FALSE
       DO UPDATE SET detail = EXCLUDED.detail, detected_at = EXCLUDED.detected_at
       RETURNING id, workspace_id, type, severity, subject_type, subject_id::text AS subject_id,
                 detail, acknowledged, acknowledged_by_user_id::text AS acknowledged_by_user_id,
                 acknowledged_at, detected_at, created_at,
                 (xmax = 0) AS xmax_is_zero`,
      [
        input.workspaceId,
        input.type,
        input.severity,
        input.subjectType,
        input.subjectId,
        JSON.stringify(input.detail),
        input.detectedAt ?? null,
      ],
    );
    const row = rows[0];
    if (!row) throw new Error('anomalies upsert returned no row — invariant violation');

    const { xmax_is_zero, ...anomalyRow } = row;
    return { row: anomalyRow, wasInsert: xmax_is_zero };
  }
}
