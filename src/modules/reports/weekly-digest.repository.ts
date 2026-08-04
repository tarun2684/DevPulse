/**
 * WeeklyDigestRepository — SQL operations for Module 6 weekly digest.
 *
 * Covers:
 *   - weekly_narrative_cache CRUD (select, upsert)
 *   - Helpers that the weekly digest service needs but that do not belong
 *     in the existing ReportsRepository (which owns the `reports` /
 *     `report_sections` / `report_runs` tables).
 *
 * Rules §5: raw SQL only, no ORM.
 * Rules §5.1.1: SQL strings belong in .sql files — only inline here for
 *   short single-use queries not warranting a standalone file; multi-line
 *   or reused queries live in sql/reports/.
 */

import type { DatabaseClient } from '../../shared/db/types.js';
import type { WorkspaceId }    from '../../shared/types/branded.js';
import type { MembershipId }   from '../../shared/types/branded.js';
import type { Plan }           from '../../shared/billing/plan-limits.js';

// ---------------------------------------------------------------------------
// Row types
// ---------------------------------------------------------------------------

export interface WeeklyNarrativeCacheRow {
  id:                      string;
  workspace_id:            WorkspaceId;
  membership_id:           MembershipId;
  /** YYYY-MM-DD Monday of the ISO week. */
  week_start:              string;
  /** YYYY-MM-DD digest day (e.g. Friday). */
  digest_date:             string;
  narrative:               string | null;
  suggestion:              string | null;
  metric_summary:          Record<string, unknown>;
  detected_patterns:       string[];
  confidence:              'high' | 'medium' | 'low' | null;
  plan_tier_at_generation: Plan;
  tone_guardrail_passed:   boolean | null;
  /** UUID set by the developer to share their narrative publicly. Null = not shared. */
  share_token:             string | null;
  generated_at:            Date;
  created_at:              Date;
  updated_at:              Date;
}

export interface UpsertNarrativeCacheInput {
  workspaceId:           WorkspaceId;
  membershipId:          MembershipId;
  weekStart:             string;
  digestDate:            string;
  narrative:             string | null;
  suggestion:            string | null;
  metricSummary:         Record<string, unknown>;
  detectedPatterns:      string[];
  confidence:            'high' | 'medium' | 'low' | null;
  planTierAtGeneration:  Plan;
  toneGuardrailPassed:   boolean | null;
}

// ---------------------------------------------------------------------------
// Repository
// ---------------------------------------------------------------------------

export class WeeklyDigestRepository {
  constructor(private readonly db: DatabaseClient) {}

  /**
   * Returns the cached narrative for one developer for one week, or null if
   * no row exists yet.
   *
   * @example
   * const row = await repo.findNarrativeCache(wsId, memberId, '2026-06-09');
   */
  async findNarrativeCache(
    workspaceId:  WorkspaceId,
    membershipId: MembershipId,
    weekStart:    string,
    client:       DatabaseClient = this.db,
  ): Promise<WeeklyNarrativeCacheRow | null> {
    const { rows } = await client.query<WeeklyNarrativeCacheRow>(
      `SELECT
         id,
         workspace_id,
         membership_id,
         week_start::text    AS week_start,
         digest_date::text   AS digest_date,
         narrative,
         suggestion,
         metric_summary,
         detected_patterns,
         confidence,
         plan_tier_at_generation,
         tone_guardrail_passed,
         share_token,
         generated_at,
         created_at,
         updated_at
       FROM weekly_narrative_cache
       WHERE workspace_id  = $1::uuid
         AND membership_id = $2::uuid
         AND week_start    = $3::date`,
      [workspaceId, membershipId, weekStart],
    );
    return rows[0] ?? null;
  }

  /**
   * Returns all cached narratives for a workspace for one ISO week, ordered
   * by membership_id for stable iteration. Used by the weekly digest service
   * to build weekly_per_member sections.
   *
   * @example
   * const rows = await repo.listNarrativesForWeek(wsId, '2026-06-09');
   */
  async listNarrativesForWeek(
    workspaceId: WorkspaceId,
    weekStart:   string,
    client:      DatabaseClient = this.db,
  ): Promise<WeeklyNarrativeCacheRow[]> {
    const { rows } = await client.query<WeeklyNarrativeCacheRow>(
      `SELECT
         id,
         workspace_id,
         membership_id,
         week_start::text    AS week_start,
         digest_date::text   AS digest_date,
         narrative,
         suggestion,
         metric_summary,
         detected_patterns,
         confidence,
         plan_tier_at_generation,
         tone_guardrail_passed,
         generated_at,
         created_at,
         updated_at
       FROM weekly_narrative_cache
       WHERE workspace_id = $1::uuid
         AND week_start   = $2::date
       ORDER BY membership_id`,
      [workspaceId, weekStart],
    );
    return rows;
  }

  /**
   * Upserts (creates or overwrites) the narrative cache row for a developer
   * for one week. Overwrites on conflict so that a re-run always replaces
   * the stale value with fresh content (Rules §5.2.5 idempotency).
   *
   * @example
   * await repo.upsertNarrativeCache({ workspaceId, membershipId, weekStart: '2026-06-09', ... }, tx);
   */
  async upsertNarrativeCache(
    input:  UpsertNarrativeCacheInput,
    client: DatabaseClient = this.db,
  ): Promise<WeeklyNarrativeCacheRow> {
    const { rows } = await client.query<WeeklyNarrativeCacheRow>(
      `INSERT INTO weekly_narrative_cache (
         workspace_id, membership_id, week_start, digest_date,
         narrative, suggestion, metric_summary, detected_patterns,
         confidence, plan_tier_at_generation, tone_guardrail_passed,
         generated_at
       )
       VALUES (
         $1::uuid, $2::uuid, $3::date, $4::date,
         $5::text, $6::text, $7::jsonb, $8::text[],
         $9::text, $10::text, $11::boolean,
         now()
       )
       ON CONFLICT (workspace_id, membership_id, week_start)
       DO UPDATE SET
         digest_date             = EXCLUDED.digest_date,
         narrative               = EXCLUDED.narrative,
         suggestion              = EXCLUDED.suggestion,
         metric_summary          = EXCLUDED.metric_summary,
         detected_patterns       = EXCLUDED.detected_patterns,
         confidence              = EXCLUDED.confidence,
         plan_tier_at_generation = EXCLUDED.plan_tier_at_generation,
         tone_guardrail_passed   = EXCLUDED.tone_guardrail_passed,
         generated_at            = now(),
         updated_at              = now()
       RETURNING
         id, workspace_id, membership_id,
         week_start::text  AS week_start,
         digest_date::text AS digest_date,
         narrative, suggestion, metric_summary, detected_patterns,
         confidence, plan_tier_at_generation, tone_guardrail_passed,
         share_token, generated_at, created_at, updated_at`,
      [
        input.workspaceId,
        input.membershipId,
        input.weekStart,
        input.digestDate,
        input.narrative,
        input.suggestion,
        JSON.stringify(input.metricSummary),
        input.detectedPatterns,
        input.confidence,
        input.planTierAtGeneration,
        input.toneGuardrailPassed,
      ],
    );

    if (!rows[0]) throw new Error('weekly_narrative_cache upsert returned no row — invariant violation');
    return rows[0];
  }

  /**
   * Returns the most recent cached narrative rows for a developer across all
   * weeks, newest first. Used by the developer personal view "My Week in Code"
   * history (Module 9.2).
   *
   * @example
   * const recent = await repo.listRecentNarrativesForMember(wsId, memberId, 8);
   */
  async listRecentNarrativesForMember(
    workspaceId:  WorkspaceId,
    membershipId: MembershipId,
    limit:        number = 8,
    client:       DatabaseClient = this.db,
  ): Promise<WeeklyNarrativeCacheRow[]> {
    const { rows } = await client.query<WeeklyNarrativeCacheRow>(
      `SELECT
         id, workspace_id, membership_id,
         week_start::text  AS week_start,
         digest_date::text AS digest_date,
         narrative, suggestion, metric_summary, detected_patterns,
         confidence, plan_tier_at_generation, tone_guardrail_passed,
         share_token, generated_at, created_at, updated_at
       FROM weekly_narrative_cache
       WHERE workspace_id  = $1::uuid
         AND membership_id = $2::uuid
       ORDER BY week_start DESC
       LIMIT $3::int`,
      [workspaceId, membershipId, limit],
    );
    return rows;
  }

  /**
   * Sets a fresh UUID share token on a narrative row, returning the updated row.
   * Called when a developer explicitly shares their weekly card (PRD §9.2).
   * Only the developer themselves can call this — enforced at the controller level.
   * Returns null if no narrative row exists for the week or if narrative is null
   * (can't share a week with no narrative).
   *
   * @example
   * const row = await repo.setShareToken(wsId, memberId, '2026-06-09');
   * // row.share_token is the UUID to embed in the shareable URL.
   */
  async setShareToken(
    workspaceId:  WorkspaceId,
    membershipId: MembershipId,
    weekStart:    string,
    client:       DatabaseClient = this.db,
  ): Promise<WeeklyNarrativeCacheRow | null> {
    const { rows } = await client.query<WeeklyNarrativeCacheRow>(
      `UPDATE weekly_narrative_cache
          SET share_token = gen_random_uuid(),
              updated_at  = now()
        WHERE workspace_id  = $1::uuid
          AND membership_id = $2::uuid
          AND week_start    = $3::date
          AND narrative IS NOT NULL
       RETURNING
         id, workspace_id, membership_id,
         week_start::text  AS week_start,
         digest_date::text AS digest_date,
         narrative, suggestion, metric_summary, detected_patterns,
         confidence, plan_tier_at_generation, tone_guardrail_passed,
         share_token, generated_at, created_at, updated_at`,
      [workspaceId, membershipId, weekStart],
    );
    return rows[0] ?? null;
  }

  /**
   * Clears the share token, revoking the public link.
   * Returns true if a row was updated, false if no matching row existed.
   *
   * @example
   * await repo.revokeShareToken(wsId, memberId, '2026-06-09');
   */
  async revokeShareToken(
    workspaceId:  WorkspaceId,
    membershipId: MembershipId,
    weekStart:    string,
    client:       DatabaseClient = this.db,
  ): Promise<boolean> {
    const { rowCount } = await client.query(
      `UPDATE weekly_narrative_cache
          SET share_token = NULL,
              updated_at  = now()
        WHERE workspace_id  = $1::uuid
          AND membership_id = $2::uuid
          AND week_start    = $3::date`,
      [workspaceId, membershipId, weekStart],
    );
    return (rowCount ?? 0) > 0;
  }

  /**
   * Looks up a narrative row by its share token for the public shareable view.
   * Only returns rows where share_token IS NOT NULL and narrative IS NOT NULL.
   *
   * @example
   * const row = await repo.findByShareToken('some-uuid-token');
   */
  async findByShareToken(
    shareToken: string,
    client:     DatabaseClient = this.db,
  ): Promise<WeeklyNarrativeCacheRow | null> {
    const { rows } = await client.query<WeeklyNarrativeCacheRow>(
      `SELECT
         id, workspace_id, membership_id,
         week_start::text  AS week_start,
         digest_date::text AS digest_date,
         narrative, suggestion, metric_summary, detected_patterns,
         confidence, plan_tier_at_generation, tone_guardrail_passed,
         share_token, generated_at, created_at, updated_at
       FROM weekly_narrative_cache
       WHERE share_token = $1::uuid
         AND narrative   IS NOT NULL`,
      [shareToken],
    );
    return rows[0] ?? null;
  }
}
