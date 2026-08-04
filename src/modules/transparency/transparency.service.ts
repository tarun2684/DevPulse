/**
 * transparency.service.ts — Module 9.3 Transparency Mode (PRD §9.3).
 *
 * Business rules enforced here:
 *
 *   - Developer-self only — membership_id always resolved from session.
 *   - No ConsentGuard — the developer sees ALL their own data regardless of
 *     consent state.  Transparency mode is the foundational trust primitive.
 *   - Growth plan only — throws FEATURE_NOT_IN_PLAN on Free/Starter.
 *   - Audit log in same transaction as every flag_note mutation (Rules §4.7.1).
 *   - No external I/O inside transactions (Rules §5.4.3).
 *   - source_data_ref is expanded to human-readable strings server-side — no
 *     additional DB queries needed; pure JSON key mapping.
 *
 * shared/with_manager transitions (share / unshare) are audit-logged
 * separately from body edits so the manager digest can show a clean
 * "developer note" label without surfacing internal system events.
 */

import { AppError }                   from '../../shared/errors/codes.js';
import type { DatabaseTransaction }   from '../../shared/db/types.js';
import type { WorkspaceId, MembershipId, UserId } from '../../shared/types/branded.js';
import type { PlanResolver }          from '../../shared/billing/plan-limits.js';
import type { AuditRepository }       from '../audit/audit.repository.js';
import type { TransparencyRepository } from './transparency.repository.js';
import type {
  CreateFlagNoteBody,
  UpdateFlagNoteBody,
  TransparencyQuery,
  TransparencyResponse,
  FlagNote,
  CcsBreakdown,
  InsightFlag,
  AnomalyFlag,
} from './transparency.schemas.js';
import type { CcsRow, InsightRow, AnomalyRow, FlagNoteRow } from './transparency.repository.js';

// ---------------------------------------------------------------------------
// source_data_ref expansion
// ---------------------------------------------------------------------------

/**
 * Expands an insight's source_data_ref JSONB to human-readable key/value pairs.
 * This is a pure mapping — no DB lookups.  Unknown keys are passed through as-is
 * so future insight types always render something sensible.
 */
function expandInsightSourceRef(ref: Record<string, unknown>): Record<string, unknown> {
  const result: Record<string, unknown> = {};

  // Common fields that appear across multiple insight types
  if (ref['period_start'] && ref['period_end']) {
    result['period'] = `${String(ref['period_start'])} – ${String(ref['period_end'])}`;
  }
  if (ref['active_days'] !== undefined) {
    result['active_days_in_window'] = ref['active_days'];
  }
  if (ref['window_days'] !== undefined) {
    result['window_days'] = ref['window_days'];
  }
  if (ref['commits'] !== undefined) {
    result['commits_in_window'] = ref['commits'];
  }
  if (ref['prs_authored'] !== undefined) {
    result['prs_authored'] = ref['prs_authored'];
  }
  if (ref['prs_reviewed'] !== undefined) {
    result['prs_reviewed'] = ref['prs_reviewed'];
  }
  if (ref['avg_lines_per_commit'] !== undefined) {
    result['avg_lines_per_commit'] = ref['avg_lines_per_commit'];
  }
  if (ref['distinct_files'] !== undefined) {
    result['distinct_files_touched'] = ref['distinct_files'];
  }
  if (ref['projects_touched'] !== undefined) {
    result['projects_touched'] = ref['projects_touched'];
  }
  if (ref['message_quality_score'] !== undefined) {
    result['avg_commit_message_quality'] = ref['message_quality_score'];
  }

  // Pass through any keys not handled above
  for (const [key, value] of Object.entries(ref)) {
    if (!(key in result) && !['period_start', 'period_end'].includes(key)) {
      result[key] = value;
    }
  }

  return result;
}

/**
 * Expands an anomaly's detail JSONB to human-readable key/value pairs.
 * Each anomaly type stores different fields in detail; we map the known ones
 * and pass through anything else unchanged.
 */
function expandAnomalyDetail(anomalyType: string, detail: Record<string, unknown>): Record<string, unknown> {
  const result: Record<string, unknown> = {};

  switch (anomalyType) {
    case 'inactivity':
      result['consecutive_inactive_days'] = detail['consecutive_inactive_days'];
      if (detail['from_date']) result['from_date'] = detail['from_date'];
      if (detail['to_date'])   result['to_date']   = detail['to_date'];
      result['description'] = `No commit or review activity for ${String(detail['consecutive_inactive_days'] ?? '?')} consecutive working days.`;
      break;

    case 'large_diff':
      result['diff_lines']          = detail['diff_lines'];
      result['developer_avg_lines'] = detail['developer_avg_lines'];
      result['multiplier']          = detail['multiplier'];
      result['commit_sha']          = detail['commit_sha'];
      result['description'] = `Commit diff is ${String(detail['multiplier'] ?? '?')}× your 30-day average.`;
      break;

    case 'force_push':
      result['branch']      = detail['branch'];
      result['pushed_at']   = detail['pushed_at'];
      result['description'] = `Force push to ${String(detail['branch'] ?? 'protected branch')}.`;
      break;

    case 'pr_stale':
      result['pr_id']          = detail['pr_id'];
      result['pr_title']       = detail['pr_title'];
      result['open_hours']     = detail['open_hours'];
      result['threshold_hours']= detail['threshold_hours'];
      result['description']    = `PR open for ${String(detail['open_hours'] ?? '?')} hours without review activity.`;
      break;

    case 'pr_merged_no_review':
      result['pr_id']       = detail['pr_id'];
      result['pr_title']    = detail['pr_title'];
      result['merged_at']   = detail['merged_at'];
      result['description'] = 'PR was merged without any review — process risk.';
      break;

    default:
      // Unknown type — pass detail through unchanged
      Object.assign(result, detail);
      break;
  }

  return result;
}

// ---------------------------------------------------------------------------
// Row → domain mappers
// ---------------------------------------------------------------------------

function rowToFlagNote(row: FlagNoteRow): FlagNote {
  return {
    id:                row.id,
    insightId:         row.insight_id,
    anomalyId:         row.anomaly_id,
    body:              row.body,
    sharedWithManager: row.shared_with_manager,
    createdAt:         row.created_at.toISOString(),
    updatedAt:         row.updated_at.toISOString(),
  };
}

function rowToInsightFlag(row: InsightRow): InsightFlag {
  const note: FlagNote | null = row.note_id
    ? {
        id:                row.note_id,
        insightId:         row.id,
        anomalyId:         null,
        body:              row.note_body!,
        sharedWithManager: row.note_shared!,
        createdAt:         row.note_created_at!.toISOString(),
        updatedAt:         row.note_updated_at!.toISOString(),
      }
    : null;

  return {
    id:                 row.id,
    type:               row.type as InsightFlag['type'],
    severity:           row.severity as InsightFlag['severity'],
    body:               row.body,
    confidence:         row.confidence as InsightFlag['confidence'],
    sourceDataExpanded: expandInsightSourceRef(row.source_data_ref),
    detectedAt:         row.created_at.toISOString(),
    currentStatus:      (row.developer_status ?? 'unacknowledged') as InsightFlag['currentStatus'],
    developerNote:      note,
  };
}

function rowToAnomalyFlag(row: AnomalyRow): AnomalyFlag {
  const note: FlagNote | null = row.note_id
    ? {
        id:                row.note_id,
        insightId:         null,
        anomalyId:         row.id,
        body:              row.note_body!,
        sharedWithManager: row.note_shared!,
        createdAt:         row.note_created_at!.toISOString(),
        updatedAt:         row.note_updated_at!.toISOString(),
      }
    : null;

  return {
    id:             row.id,
    type:           row.type,
    severity:       row.severity as AnomalyFlag['severity'],
    detailExpanded: expandAnomalyDetail(row.type, row.detail),
    detectedAt:     row.detected_at.toISOString(),
    currentStatus:  (row.developer_status ?? 'unacknowledged') as AnomalyFlag['currentStatus'],
    developerNote:  note,
  };
}

function rowToCcsBreakdown(row: CcsRow): CcsBreakdown {
  const weights = row.weights_used;

  // Build sub-scores with underlying data descriptions
  const subScores = [
    {
      name:                  'consistency' as const,
      weight:                weights['consistency'] ?? 0.25,
      sub_score:             row.consistency,
      weighted_contribution: row.consistency * (weights['consistency'] ?? 0.25),
      underlying_data:       {
        description: 'Regularity of commits over the trailing 14 days. Rewards steady daily contribution; penalises burst-then-silence patterns.',
        window_days: 14,
      },
    },
    {
      name:                  'depth' as const,
      weight:                weights['depth'] ?? 0.20,
      sub_score:             row.depth,
      weighted_contribution: row.depth * (weights['depth'] ?? 0.20),
      underlying_data:       {
        description: 'Average lines changed per commit. Penalises trivially small (≤5 lines) and abnormally large (≥1000 lines) commits.',
      },
    },
    {
      name:                  'message_quality' as const,
      weight:                weights['message_quality'] ?? 0.20,
      sub_score:             row.message_quality,
      weighted_contribution: row.message_quality * (weights['message_quality'] ?? 0.20),
      underlying_data:       {
        description: 'AI-assessed clarity, intent, and context of commit messages over the trailing 14 days.',
      },
    },
    {
      name:                  'review_participation' as const,
      weight:                weights['review_participation'] ?? 0.20,
      sub_score:             row.review_participation,
      weighted_contribution: row.review_participation * (weights['review_participation'] ?? 0.20),
      underlying_data:       {
        description: 'Ratio of PRs reviewed to PRs authored. Authors who never review others score lower.',
      },
    },
    {
      name:                  'spread' as const,
      weight:                weights['spread'] ?? 0.15,
      sub_score:             row.spread,
      weighted_contribution: row.spread * (weights['spread'] ?? 0.15),
      underlying_data:       {
        description: 'Variety of files and modules touched. Rewards breadth; penalises concentrated churn on a single file or directory.',
      },
    },
  ];

  return {
    score_date:  row.score_date,
    score:       row.score,
    trend_7d:    row.trend_7d,
    trend_30d:   row.trend_30d,
    sub_scores:  subScores,
    computed_at: row.computed_at.toISOString(),
  };
}

// ---------------------------------------------------------------------------
// Service deps
// ---------------------------------------------------------------------------

export interface TransparencyServiceDeps {
  repo:            TransparencyRepository;
  auditRepo:       AuditRepository;
  planResolver:    PlanResolver;
  withTransaction: DatabaseTransaction;
}

// ---------------------------------------------------------------------------
// Service
// ---------------------------------------------------------------------------

export class TransparencyService {
  constructor(private readonly deps: TransparencyServiceDeps) {}

  // ── Plan gate ──────────────────────────────────────────────────────────────

  async #assertGrowthPlan(workspaceId: WorkspaceId): Promise<void> {
    const plan = await this.deps.planResolver.resolvePlan(workspaceId);
    if (plan !== 'growth') {
      throw new AppError('FEATURE_NOT_IN_PLAN', { feature: 'transparency_mode', upgrade_to: 'growth' });
    }
  }

  // ── Membership resolution ─────────────────────────────────────────────────

  async #resolveMembership(userId: UserId, workspaceId: WorkspaceId): Promise<MembershipId> {
    const mid = await this.deps.repo.findMembershipId(userId, workspaceId);
    if (!mid) throw new AppError('MEMBERSHIP_NOT_FOUND');
    return mid;
  }

  // ── GET /me/transparency ──────────────────────────────────────────────────

  /**
   * Returns the full transparency payload for the authenticated developer:
   * CCS breakdown + all AI insights and anomalies targeting them.
   *
   * @example
   * const data = await service.getTransparency(userId, workspaceId, {
   *   insightLimit: 50, insightOffset: 0, anomalyLimit: 50, anomalyOffset: 0,
   * });
   */
  async getTransparency(
    userId:      UserId,
    workspaceId: WorkspaceId,
    query:       TransparencyQuery,
  ): Promise<TransparencyResponse> {
    await this.#assertGrowthPlan(workspaceId);
    const membershipId = await this.#resolveMembership(userId, workspaceId);

    const [ccsRow, insightRows, anomalyRows] = await Promise.all([
      this.deps.repo.getLatestCcs(membershipId, workspaceId),
      this.deps.repo.getDeveloperInsights(
        workspaceId, membershipId, query.insightLimit, query.insightOffset,
      ),
      this.deps.repo.getDeveloperAnomalies(
        workspaceId, membershipId, query.anomalyLimit, query.anomalyOffset,
      ),
    ]);

    return {
      commitContextScoreBreakdown: ccsRow ? rowToCcsBreakdown(ccsRow) : null,
      flagsAboutMe: {
        insights:  insightRows.map(rowToInsightFlag),
        anomalies: anomalyRows.map(rowToAnomalyFlag),
      },
    };
  }

  // ── POST /me/transparency/notes ───────────────────────────────────────────

  /**
   * Creates a flag note on an insight or anomaly.
   * Validates that the target belongs to the requesting developer.
   * Writes audit log in the same transaction.
   *
   * @example
   * const note = await service.createFlagNote(userId, workspaceId, {
   *   insightId: 'uuid',
   *   body: 'Context: refactoring sprint.',
   * });
   */
  async createFlagNote(
    userId:      UserId,
    workspaceId: WorkspaceId,
    body:        CreateFlagNoteBody,
  ): Promise<FlagNote> {
    await this.#assertGrowthPlan(workspaceId);
    const membershipId = await this.#resolveMembership(userId, workspaceId);

    // Validate target belongs to this developer
    if (body.insightId) {
      const valid = await this.deps.repo.insightBelongsToMember(
        body.insightId, membershipId, workspaceId,
      );
      if (!valid) throw new AppError('INSIGHT_NOT_FOUND');
    }

    if (body.anomalyId) {
      const valid = await this.deps.repo.anomalyBelongsToMember(
        body.anomalyId, membershipId, workspaceId,
      );
      if (!valid) throw new AppError('ANOMALY_NOT_FOUND');
    }

    const row = await this.deps.withTransaction(async (tx) => {
      const inserted = await this.deps.repo.insertFlagNote(
        {
          membershipId,
          insightId: body.insightId ?? null,
          anomalyId: body.anomalyId ?? null,
          body:      body.body,
        },
        tx,
      );

      await this.deps.auditRepo.insert(
        {
          workspaceId,
          actorUserId:  userId,
          actionType:   'flag_note.created',
          targetType:   'flag_note',
          targetId:     inserted.id,
          priorState:   null,
          newState:     {
            insight_id: body.insightId ?? null,
            anomaly_id: body.anomalyId ?? null,
            body_length: body.body.length,
          },
          metadata:     {},
        },
        tx,
      );

      return inserted;
    });

    return rowToFlagNote(row);
  }

  // ── PATCH /me/transparency/notes/:noteId ──────────────────────────────────

  /**
   * Updates a flag note's body and/or shared_with_manager flag.
   *
   * Share/unshare transitions are audit-logged with the prior state so the
   * audit trail clearly shows when a developer chose to share or retract a
   * note from the manager.
   *
   * @example
   * // Share with manager
   * const note = await service.updateFlagNote(userId, workspaceId, noteId, {
   *   sharedWithManager: true,
   * });
   */
  async updateFlagNote(
    userId:      UserId,
    workspaceId: WorkspaceId,
    noteId:      string,
    body:        UpdateFlagNoteBody,
  ): Promise<FlagNote> {
    await this.#assertGrowthPlan(workspaceId);
    const membershipId = await this.#resolveMembership(userId, workspaceId);

    const current = await this.deps.repo.findFlagNoteById(noteId, membershipId);
    if (!current) throw new AppError('FLAG_NOTE_NOT_FOUND');

    const updated = await this.deps.withTransaction(async (tx) => {
      const row = await this.deps.repo.updateFlagNote(
        noteId,
        membershipId,
        body.body            ?? null,
        body.sharedWithManager ?? null,
        tx,
      );

      if (!row) throw new AppError('FLAG_NOTE_NOT_FOUND');

      // Determine which fields changed for the audit entry
      const priorState: Record<string, unknown> = {};
      const newState:   Record<string, unknown> = {};

      if (body.body !== undefined && body.body !== current.body) {
        priorState['body_length'] = current.body.length;
        newState['body_length']   = body.body.length;
      }

      if (
        body.sharedWithManager !== undefined &&
        body.sharedWithManager !== current.shared_with_manager
      ) {
        priorState['shared_with_manager'] = current.shared_with_manager;
        newState['shared_with_manager']   = body.sharedWithManager;
      }

      await this.deps.auditRepo.insert(
        {
          workspaceId,
          actorUserId:  userId,
          actionType:   'flag_note.updated',
          targetType:   'flag_note',
          targetId:     noteId,
          priorState:   Object.keys(priorState).length > 0 ? priorState : null,
          newState:     Object.keys(newState).length > 0   ? newState   : null,
          metadata:     {},
        },
        tx,
      );

      return row;
    });

    return rowToFlagNote(updated);
  }

  // ── DELETE /me/transparency/notes/:noteId ─────────────────────────────────

  /**
   * Soft-deletes a flag note. Returns void (204 semantics).
   *
   * @example
   * await service.deleteFlagNote(userId, workspaceId, noteId);
   */
  async deleteFlagNote(
    userId:      UserId,
    workspaceId: WorkspaceId,
    noteId:      string,
  ): Promise<void> {
    await this.#assertGrowthPlan(workspaceId);
    const membershipId = await this.#resolveMembership(userId, workspaceId);

    const current = await this.deps.repo.findFlagNoteById(noteId, membershipId);
    if (!current) throw new AppError('FLAG_NOTE_NOT_FOUND');

    await this.deps.withTransaction(async (tx) => {
      const result = await this.deps.repo.softDeleteFlagNote(noteId, membershipId, tx);
      if (!result) throw new AppError('FLAG_NOTE_NOT_FOUND');

      await this.deps.auditRepo.insert(
        {
          workspaceId,
          actorUserId:  userId,
          actionType:   'flag_note.deleted',
          targetType:   'flag_note',
          targetId:     noteId,
          priorState:   { shared_with_manager: current.shared_with_manager },
          newState:     { deleted: true },
          metadata:     {},
        },
        tx,
      );
    });
  }
}
