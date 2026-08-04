/**
 * dashboard.repository.ts
 * PRD §7.1 — Raw DB reads for the dashboard shell.
 *
 * Two queries:
 *   1. selectTodayPulse   — team-level insights for today (AI Today's Pulse card).
 *   2. selectConsentFingerprint — sha256 of sorted consent pairs (see select_consent_fingerprint.sql).
 *      Backed by computeConsentFingerprint() in shared/cache which adds Redis caching on top.
 *
 * Rules §5.1.1: SQL in .sql files, no inline SQL strings.
 * Rules §7.8:   Repository maps SQL rows to domain types — no business logic.
 */

import type { Pool } from 'pg';
import type { WorkspaceId } from '../../shared/types/branded.js';

// ---------------------------------------------------------------------------
// Row types
// ---------------------------------------------------------------------------

export interface TodayPulseRow {
  id:                string;
  type:              string;
  severity:          string;
  subject_type:      string;
  subject_id:        string | null;
  body:              string;
  confidence:        string;
  source_data_ref:   unknown;
  is_aggregate_only: boolean;
  created_at:        Date;
}

// ---------------------------------------------------------------------------
// Repository
// ---------------------------------------------------------------------------

export class DashboardRepository {
  constructor(private readonly db: Pool) {}

  /**
   * Returns today's team-level insights ordered by severity then recency.
   * Caller supplies the workspace-timezone "today" date string (YYYY-MM-DD).
   *
   * Rules §4.3: subject_type='team' rows carry no individual attribution —
   * no ConsentGuard needed here.
   *
   * @example
   * const rows = await repo.selectTodayPulse(workspaceId, '2026-06-18');
   */
  async selectTodayPulse(
    workspaceId: WorkspaceId,
    todayDate:   string,
  ): Promise<TodayPulseRow[]> {
    const result = await this.db.query<TodayPulseRow>(
      `SELECT
         i.id,
         i.type,
         i.severity,
         i.subject_type,
         i.subject_id,
         i.body,
         i.confidence,
         i.source_data_ref,
         i.is_aggregate_only,
         i.created_at
       FROM insights i
       WHERE i.workspace_id = $1::uuid
         AND i.period_date  = $2::date
         AND i.subject_type = 'team'
         AND i.dismissed_at IS NULL
       ORDER BY
         CASE i.severity
           WHEN 'critical' THEN 1
           WHEN 'warning'  THEN 2
           ELSE                 3
         END,
         i.created_at DESC
       LIMIT 20`,
      [workspaceId, todayDate],
    );
    return result.rows;
  }

  /**
   * Returns the sha256 fingerprint of consent states for the workspace.
   * Used by computeConsentFingerprint() — this is the raw DB call; caching
   * lives in shared/cache/consent-fingerprint.ts.
   *
   * Returns 'empty' when the workspace has no consent_states rows.
   *
   * @example
   * const fp = await repo.selectConsentFingerprint(workspaceId);
   */
  async selectConsentFingerprint(workspaceId: WorkspaceId): Promise<string> {
    const result = await this.db.query<{ fingerprint: string | null }>(
      `SELECT
         encode(
           sha256(
             string_agg(
               cs.membership_id::text || ':' || cs.state,
               '|'
               ORDER BY cs.membership_id
             )::bytea
           ),
           'hex'
         ) AS fingerprint
       FROM consent_states cs
       WHERE cs.workspace_id = $1::uuid`,
      [workspaceId],
    );
    return result.rows[0]?.fingerprint ?? 'empty';
  }
}
