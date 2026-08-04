/**
 * unusual-activity.repository.ts — Module 8.2 Unusual Activity Detection.
 *
 * Provides four baseline-computation queries needed by UnusualActivityService
 * to evaluate per-commit thresholds at ingestion time (Module 2.5
 * normalization, point-in-time, not periodic scan).
 *
 * All queries span the prior 30 calendar days of commits for the given
 * membership.  Baseline data comes from two sources:
 *
 *   dev_daily_aggregates — pre-computed daily rollup, safe to read (no lock
 *     contention) and accurate as of the last recompute.  Used for
 *     `large_diff` (30-day average diff size).
 *
 *   commits — raw per-commit data, needed for percentile calculations that
 *     dev_daily_aggregates does not carry:
 *     • `outside_hours` — p10/p90 of commit_hour (SMALLINT 0–23 UTC-local).
 *     • `file_deletion_spike` — p95 of files_deleted per commit.
 *
 * Rules §5.2.7: no N+1 — each baseline is a single aggregation query.
 * Rules §4.10.1: anomalies computed for ALL developers regardless of consent;
 *   ConsentGuard is enforced ONLY at read/notification time downstream.
 */

import type { DatabaseClient } from '../../shared/db/types.js';
import type { WorkspaceId, MembershipId } from '../../shared/types/branded.js';

/** Rolling avg diff size (lines_added + lines_removed) per commit over last 30 days. */
export interface LargeDiffBaseline {
  avg_diff_per_commit: number;
  sample_days: number;
}

/** p10/p90 of commit_hour (0–23) from last 30 days of commits for the developer. */
export interface CommitHourWindow {
  p10_hour: number;
  p90_hour: number;
  sample_commits: number;
}

/** p95 of files_deleted per commit over last 30 days. */
export interface FileDeletionBaseline {
  p95_files_deleted: number;
  sample_commits: number;
}

export class UnusualActivityRepository {
  constructor(private readonly db: DatabaseClient) {}

  /**
   * Returns the developer's 30-day rolling average diff size (lines_added +
   * lines_removed per commit) from dev_daily_aggregates.
   *
   * The aggregate stores total lines_added, total lines_removed, and
   * total_commits per day — we derive avg per commit as
   * SUM(lines_added + lines_removed) / NULLIF(SUM(total_commits), 0).
   *
   * Returns null when the developer has fewer than 2 days of history (too
   * little data to establish a reliable baseline; caller should skip the
   * large_diff check for that commit).
   *
   * @example
   * const baseline = await repo.getLargeDiffBaseline(wsId, membershipId);
   * if (baseline && commit.diff > rules.large_diff_multiplier * baseline.avg_diff_per_commit) { ... }
   */
  async getLargeDiffBaseline(
    workspaceId: WorkspaceId,
    membershipId: MembershipId,
    client: DatabaseClient = this.db,
  ): Promise<LargeDiffBaseline | null> {
    const { rows } = await client.query<{ avg_diff: string; sample_days: string }>(
      `SELECT
         SUM(lines_added + lines_removed)::numeric / NULLIF(SUM(total_commits), 0) AS avg_diff,
         COUNT(*) AS sample_days
       FROM dev_daily_aggregates
       WHERE workspace_id  = $1::uuid
         AND membership_id = $2::uuid
         AND date >= (CURRENT_DATE - INTERVAL '30 days')
         AND total_commits > 0`,
      [workspaceId, membershipId],
    );

    const row = rows[0];
    if (!row || row.avg_diff === null || Number(row.sample_days) < 2) return null;

    return {
      avg_diff_per_commit: Number(row.avg_diff),
      sample_days: Number(row.sample_days),
    };
  }

  /**
   * Returns the developer's p10/p90 commit_hour window from the commits
   * table over the prior 30 days.  commit_hour is stored as workspace-local
   * hour (0–23) by the normalization pipeline (§2.5 step 9).
   *
   * Returns null when fewer than 10 commits exist in the window — not enough
   * data to derive reliable percentiles; caller should skip outside_hours.
   *
   * @example
   * const window = await repo.getCommitHourWindow(wsId, membershipId);
   * if (window && (commitHour < window.p10_hour || commitHour > window.p90_hour)) { ... }
   */
  async getCommitHourWindow(
    workspaceId: WorkspaceId,
    membershipId: MembershipId,
    client: DatabaseClient = this.db,
  ): Promise<CommitHourWindow | null> {
    const { rows } = await client.query<{
      p10_hour: string;
      p90_hour: string;
      sample_commits: string;
    }>(
      `SELECT
         PERCENTILE_CONT(0.10) WITHIN GROUP (ORDER BY commit_hour) AS p10_hour,
         PERCENTILE_CONT(0.90) WITHIN GROUP (ORDER BY commit_hour) AS p90_hour,
         COUNT(*)                                                    AS sample_commits
       FROM commits
       WHERE workspace_id          = $1::uuid
         AND author_membership_id  = $2::uuid
         AND committed_at         >= now() - INTERVAL '30 days'`,
      [workspaceId, membershipId],
    );

    const row = rows[0];
    if (!row || Number(row.sample_commits) < 10) return null;

    return {
      p10_hour: Math.floor(Number(row.p10_hour)),
      p90_hour: Math.ceil(Number(row.p90_hour)),
      sample_commits: Number(row.sample_commits),
    };
  }

  /**
   * Returns the developer's p95 of files_deleted per commit from the commits
   * table over the prior 30 days.
   *
   * Returns null when fewer than 10 commits exist — not enough data for a
   * stable p95; caller should skip file_deletion_spike.
   *
   * @example
   * const baseline = await repo.getFileDeletionBaseline(wsId, membershipId);
   * if (baseline && commit.files_deleted > baseline.p95_files_deleted) { ... }
   */
  async getFileDeletionBaseline(
    workspaceId: WorkspaceId,
    membershipId: MembershipId,
    client: DatabaseClient = this.db,
  ): Promise<FileDeletionBaseline | null> {
    const { rows } = await client.query<{
      p95_files_deleted: string;
      sample_commits: string;
    }>(
      `SELECT
         PERCENTILE_CONT(0.95) WITHIN GROUP (ORDER BY files_deleted) AS p95_files_deleted,
         COUNT(*)                                                      AS sample_commits
       FROM commits
       WHERE workspace_id          = $1::uuid
         AND author_membership_id  = $2::uuid
         AND committed_at         >= now() - INTERVAL '30 days'`,
      [workspaceId, membershipId],
    );

    const row = rows[0];
    if (!row || Number(row.sample_commits) < 10) return null;

    return {
      p95_files_deleted: Math.ceil(Number(row.p95_files_deleted)),
      sample_commits: Number(row.sample_commits),
    };
  }

  /**
   * Resolves whether a force-push branch is "protected" — either the
   * force_push_events row already has is_protected_branch=true (set by the
   * platform mapper from webhook metadata), OR the branch name matches a
   * protected-branch naming convention (main, master, or any branch whose
   * name starts with "release").
   *
   * This method exists because the platform mapper's is_protected_branch flag
   * is derived from the webhook payload's `protected` field, which GitHub/
   * GitLab does not consistently populate for every event type.  The
   * name-pattern fallback ensures critical force-push anomalies fire even
   * when the webhook omits the flag.
   *
   * @example
   * const isProtected = repo.isProtectedBranchName('release/2.1.0'); // true
   * const isProtected = repo.isProtectedBranchName('feature/my-work'); // false
   */
  isProtectedBranchName(branchName: string): boolean {
    const lower = branchName.toLowerCase();
    return (
      lower === 'main' ||
      lower === 'master' ||
      lower.startsWith('release/') ||
      lower.startsWith('release-')
    );
  }

  /**
   * Upserts a developer-subject anomaly row with dedup via the partial unique
   * index `anomalies_open_dedup_uidx` (migration 0049).  Returns the row and
   * whether this was a fresh insert (xmax=0) versus a detail refresh.
   *
   * @example
   * const { row, wasInsert } = await repo.upsertAnomaly({
   *   workspaceId, type: 'large_diff', severity: 'warning',
   *   subjectId: membershipId,
   *   detail: { diff_size: 3000, avg_diff_per_commit: 120, multiplier: 25.0 },
   * });
   */
  async upsertAnomaly(
    input: {
      workspaceId: WorkspaceId;
      type: import('./anomaly.repository.js').AnomalyType;
      severity: import('./anomaly.repository.js').AnomalySeverity;
      subjectId: string;
      detail: Record<string, unknown>;
      detectedAt?: Date;
    },
    client: DatabaseClient = this.db,
  ): Promise<{ row: import('./anomaly.repository.js').AnomalyRow; wasInsert: boolean }> {
    const { rows } = await client.query<
      import('./anomaly.repository.js').AnomalyRow & { xmax_is_zero: boolean }
    >(
      `INSERT INTO anomalies (workspace_id, type, severity, subject_type, subject_id, detail, detected_at)
       VALUES ($1::uuid, $2::text, $3::text, 'developer', $4::uuid, $5::jsonb, COALESCE($6::timestamptz, now()))
       ON CONFLICT (workspace_id, type, subject_type, subject_id) WHERE acknowledged = FALSE
       DO UPDATE SET detail = EXCLUDED.detail, detected_at = EXCLUDED.detected_at
       RETURNING id, workspace_id, type, severity, subject_type,
                 subject_id::text AS subject_id,
                 detail, acknowledged,
                 acknowledged_by_user_id::text AS acknowledged_by_user_id,
                 acknowledged_at, detected_at, created_at,
                 (xmax = 0) AS xmax_is_zero`,
      [
        input.workspaceId,
        input.type,
        input.severity,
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
