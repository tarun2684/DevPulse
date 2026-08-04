/**
 * insights.service.ts — read/write side of Module 4.2 Insight History (PRD §4.9, §4.8).
 *
 * Generation (the ai.daily_insights worker) is handled by
 * DailyInsightsService — this service covers the manager-facing APIs:
 *
 *   - list(): returns insights with consent projection applied. Rows with
 *     subject_type='developer' and is_aggregate_only=true are NEVER returned
 *     with a name or membership ID — they are folded into an anonymous
 *     subject_type='team' entry (PRD §4.3, Rules §4.2/§4.3). This is the
 *     read-time enforcement half of the compute/read split (Rules §4.10.1).
 *   - summary(): weekly counts by insight type (§4.9).
 *   - recordFeedback(): manager accurate/inaccurate feedback, audit-logged in
 *     the same transaction (Rules §4.7.1).
 */

import type { WorkspaceId, UserId, MembershipId } from '../../shared/types/branded.js';
import type { ProjectId } from '../projects/projects.repository.js';
import type { DatabaseTransaction } from '../../shared/db/types.js';
import { AppError } from '../../shared/errors/codes.js';
import {
  InsightsRepository,
  type InsightRow,
  type InsightShareRow,
  type ListInsightsFilters,
  type ListInsightHistoryFilters,
  type ManagerFeedback,
  type PromptVersionAccuracyRow,
  type WeeklyInsightCounts,
} from './insights.repository.js';
import type { AuditRepository } from '../audit/audit.repository.js';
import type { MembershipsRepository } from '../memberships/memberships.repository.js';
import type { ProjectsRepository } from '../projects/projects.repository.js';
import type { UsersRepository } from '../auth/users.repository.js';

export interface ProjectedInsight {
  id:               string;
  subject_type:     'developer' | 'project' | 'team';
  subject_id:       string;
  subject_name:     string | null;
  period_date:      string;
  type:             InsightRow['type'];
  severity:         InsightRow['severity'];
  body:             string;
  confidence:       InsightRow['confidence'];
  source_data_ref:  InsightRow['source_data_ref'];
  prompt_key:       string;
  prompt_version:   number;
  manager_feedback: ManagerFeedback | null;
  created_at:       string;
}

export interface InsightsServiceDeps {
  insightsRepo:    InsightsRepository;
  membershipsRepo: MembershipsRepository;
  projectsRepo:    ProjectsRepository;
  usersRepo:       UsersRepository;
  auditRepo:       AuditRepository;
  withTx:          DatabaseTransaction;
}

export class InsightsService {
  constructor(private readonly deps: InsightsServiceDeps) {}

  /**
   * @example
   * const { items, nextCursor } = await service.list(wsId, {
   *   type: 'flag', severity: 'warning', fromDate: '2026-06-06', toDate: '2026-06-12', pageSize: 20,
   * });
   */
  async list(
    workspaceId: WorkspaceId,
    filters: ListInsightsFilters,
  ): Promise<{ items: ProjectedInsight[]; nextCursor: string | null }> {
    const rows = await this.deps.insightsRepo.listForWorkspace(workspaceId, filters);

    const nextCursor = rows.length === filters.pageSize ? rows[rows.length - 1]!.id : null;

    const items = await Promise.all(rows.map((row) => this.#project(workspaceId, row)));

    return { items, nextCursor };
  }

  /**
   * @example
   * const summary = await service.summary(wsId, '2026-06-06', '2026-06-12');
   * // => { from: '2026-06-06', to: '2026-06-12', counts: { recognition: 4, flag: 2, suggestion: 1, anomaly: 0 } }
   */
  async summary(workspaceId: WorkspaceId, fromDate: string, toDate: string): Promise<{
    from: string; to: string; counts: Record<InsightRow['type'], number>;
  }> {
    const counts = await this.deps.insightsRepo.countByType(workspaceId, fromDate, toDate);
    return { from: fromDate, to: toDate, counts };
  }

  /**
   * Records manager feedback in the same transaction as the audit_log write
   * (Rules §4.7.1).
   *
   * @example
   * const result = await service.recordFeedback(wsId, insightId, actorUserId, 'inaccurate');
   */
  async recordFeedback(
    workspaceId: WorkspaceId,
    insightId: string,
    actorUserId: UserId,
    feedback: ManagerFeedback,
  ): Promise<{ id: string; manager_feedback: ManagerFeedback; feedback_at: Date }> {
    const { insightsRepo, auditRepo, withTx } = this.deps;

    return withTx(async (tx) => {
      const row = await insightsRepo.recordFeedback(
        { insightId, workspaceId, actorUserId, feedback },
        auditRepo,
        tx,
      );
      if (!row.feedback_at) throw new AppError('INTERNAL_ERROR', { reason: 'feedback_at not set after update' });
      return { id: row.id, manager_feedback: feedback, feedback_at: row.feedback_at };
    });
  }

  // ---------------------------------------------------------------------------
  // Manager edit-before-share (PRD §4.8)
  // ---------------------------------------------------------------------------

  /**
   * Manager shares an AI-drafted insight with the developer it concerns,
   * optionally editing the body first. Both the original and edited bodies
   * are persisted; audit_log is written in the SAME transaction
   * (Rules §4.7.1).
   *
   * Only insights where subject_type='developer' and is_aggregate_only=false
   * may be shared — sharing an anonymous/aggregate-only insight by name would
   * leak the underlying individual signal (PRD §4.3, Rules §4.2.1/§4.3). The
   * developer must currently hold the membership the insight names.
   *
   * @example
   * const share = await service.shareInsight(wsId, insightId, managerUserId, 'A steadier rhythm this week — nice work!');
   */
  async shareInsight(
    workspaceId: WorkspaceId,
    insightId: string,
    actorUserId: UserId,
    editedBody: string,
  ): Promise<InsightShareRow> {
    const { insightsRepo, auditRepo, withTx } = this.deps;

    const insight = await insightsRepo.findById(workspaceId, insightId);
    if (!insight) throw new AppError('NOT_FOUND', { resource: 'insight' });

    if (insight.subject_type !== 'developer' || insight.is_aggregate_only) {
      throw new AppError('CONSENT_NOT_GRANTED', { insightId, reason: 'insight is not shareable with a named developer' });
    }

    return withTx(async (tx) => insightsRepo.insertShare(
      {
        workspaceId,
        insightId,
        sharedByUserId: actorUserId,
        sharedWithMembershipId: insight.subject_id as MembershipId,
        originalBody: insight.body,
        editedBody,
      },
      auditRepo,
      tx,
    ));
  }

  /**
   * Lists insights shared with the calling developer (their own personal
   * view, PRD §9). No ConsentGuard needed — a developer always sees their
   * own data (Rules §4.2.1 cross-module consent flow: "DEVELOPER -> can ONLY
   * see their own data", which this query enforces via membershipId).
   *
   * @example
   * const { items, nextCursor } = await service.listSharedWithMe(wsId, membershipId, { pageSize: 20 });
   */
  async listSharedWithMe(
    workspaceId: WorkspaceId,
    membershipId: MembershipId,
    filters: { cursorId?: string; pageSize: number },
  ): Promise<{ items: InsightShareRow[]; nextCursor: string | null }> {
    const rows = await this.deps.insightsRepo.listSharedWithMembership(workspaceId, membershipId, filters);
    const nextCursor = rows.length === filters.pageSize ? rows[rows.length - 1]!.id : null;
    return { items: rows, nextCursor };
  }

  // ---------------------------------------------------------------------------
  // Prompt version analytics (PRD §4.8)
  // ---------------------------------------------------------------------------

  /**
   * Ranks (prompt_key, prompt_version) by manager feedback accuracy rate —
   * aggregate counts only, no individual developer data, no ConsentGuard
   * needed (Rules §4.2.1).
   *
   * @example
   * const rows = await service.promptAnalytics(wsId);
   * // => [{ prompt_key: 'developer_insight', prompt_version: 2, total_insights: 12, feedback_count: 5, accurate_count: 4, inaccurate_count: 1, accuracy_rate: 0.8 }, ...]
   */
  async promptAnalytics(workspaceId: WorkspaceId): Promise<PromptVersionAccuracyRow[]> {
    return this.deps.insightsRepo.getPromptVersionAccuracy(workspaceId);
  }

  // ---------------------------------------------------------------------------
  // Insight History (PRD §4.9, migration 0031)
  // ---------------------------------------------------------------------------

  /**
   * Insight History list — workspace-wide, filterable, ordered newest-first
   * by created_at. Unlike {@link list} (which folds non-consented developer
   * rows to anonymous subject_type='team'), this FILTERS those rows out
   * entirely for other viewers (PRD §4.9). A developer viewing their own
   * history (subject_id === callerMembershipId) sees everything regardless
   * of consent.
   *
   * @example
   * const { items, nextCursor } = await service.listHistory(wsId, {
   *   type: 'flag', severity: 'warning', pageSize: 20,
   * }, callerMembershipId);
   */
  async listHistory(
    workspaceId: WorkspaceId,
    filters: Omit<ListInsightHistoryFilters, 'callerMembershipId' | 'cursorCreatedAt' | 'cursorId'> & { cursor?: string },
    callerMembershipId: MembershipId | undefined,
  ): Promise<{ items: ProjectedInsight[]; nextCursor: string | null }> {
    const decodedCursor = filters.cursor ? decodeHistoryCursor(filters.cursor) : null;

    const rows = await this.deps.insightsRepo.listHistoryForWorkspace(workspaceId, {
      subjectType:        filters.subjectType,
      subjectId:          filters.subjectId,
      type:               filters.type,
      severity:           filters.severity,
      fromDate:           filters.fromDate,
      toDate:             filters.toDate,
      cursorCreatedAt:    decodedCursor?.createdAt,
      cursorId:           decodedCursor?.id,
      pageSize:           filters.pageSize,
      callerMembershipId,
    });

    const nextCursor = rows.length === filters.pageSize
      ? encodeHistoryCursor(rows[rows.length - 1]!)
      : null;

    const items = await Promise.all(rows.map((row) => this.#projectHistory(workspaceId, row)));

    return { items, nextCursor };
  }

  /**
   * Insight History detail — full insight including source_data_ref. Applies
   * the same consent filter as {@link listHistory}: throws NOT_FOUND for a
   * non-consented developer-subject insight unless the caller is that
   * developer (self-view exception). NOT_FOUND (not a 403) avoids confirming
   * the existence of a filtered-out insight (PRD §4.9).
   *
   * @example
   * const insight = await service.getHistoryDetail(wsId, insightId, callerMembershipId);
   */
  async getHistoryDetail(
    workspaceId: WorkspaceId,
    insightId: string,
    callerMembershipId: MembershipId | undefined,
  ): Promise<ProjectedInsight> {
    const row = await this.deps.insightsRepo.findByIdForViewer(workspaceId, insightId, callerMembershipId);
    if (!row) throw new AppError('NOT_FOUND', { resource: 'insight' });

    return this.#projectHistory(workspaceId, row);
  }

  /**
   * Insight History weekly summary — counts of recognitions/flags/
   * suggestions/anomalies created in the past 7 days vs. the 7 days before
   * that (PRD §4.9). Applies the same consent filter as {@link listHistory}.
   *
   * @example
   * const summary = await service.weeklySummaryComparison(wsId, callerMembershipId);
   * // => { current_week: { from, to, counts }, prior_week: { from, to, counts } }
   */
  async weeklySummaryComparison(
    workspaceId: WorkspaceId,
    callerMembershipId: MembershipId | undefined,
  ): Promise<{ current_week: WeeklyInsightCounts; prior_week: WeeklyInsightCounts }> {
    const { currentWeek, priorWeek } = await this.deps.insightsRepo.countByTypeWithComparison(workspaceId, callerMembershipId);
    return { current_week: currentWeek, prior_week: priorWeek };
  }

  // ---------------------------------------------------------------------------
  // Consent projection
  // ---------------------------------------------------------------------------

  /**
   * Projects a raw insight row to the manager-safe wire shape.
   *
   * - subject_type='developer', is_aggregate_only=false → resolve real name.
   * - subject_type='developer', is_aggregate_only=true  → fold to
   *   subject_type='team'/subject_id=workspaceId, subject_name=null. The
   *   underlying membership_id is NEVER included in the response.
   * - subject_type='project'/'team' → resolve display name where applicable.
   */
  async #project(workspaceId: WorkspaceId, row: InsightRow): Promise<ProjectedInsight> {
    const base = {
      id:               row.id,
      period_date:      row.period_date,
      type:             row.type,
      severity:         row.severity,
      body:             row.body,
      confidence:       row.confidence,
      source_data_ref:  row.source_data_ref,
      prompt_key:       row.prompt_key,
      prompt_version:   row.prompt_version,
      manager_feedback: row.manager_feedback,
      created_at:       row.created_at.toISOString(),
    };

    if (row.subject_type === 'developer') {
      if (row.is_aggregate_only) {
        return {
          ...base,
          subject_type: 'team',
          subject_id:   workspaceId,
          subject_name: null,
        };
      }

      const membership = await this.deps.membershipsRepo.findById(row.subject_id as MembershipId, workspaceId);
      const user = membership ? await this.deps.usersRepo.findById(membership.user_id as UserId) : null;
      return {
        ...base,
        subject_type: 'developer',
        subject_id:   row.subject_id,
        subject_name: user?.full_name ?? null,
      };
    }

    if (row.subject_type === 'project') {
      const project = await this.deps.projectsRepo.findById(row.subject_id as ProjectId, workspaceId);
      return {
        ...base,
        subject_type: 'project',
        subject_id:   row.subject_id,
        subject_name: project?.name ?? null,
      };
    }

    return {
      ...base,
      subject_type: 'team',
      subject_id:   row.subject_id,
      subject_name: null,
    };
  }

  /**
   * Projects a raw insight row to the Insight History wire shape (PRD §4.9).
   *
   * Rows reaching this method have ALREADY passed the consent filter in
   * {@link InsightsRepository.listHistoryForWorkspace} /
   * {@link InsightsRepository.findByIdForViewer} — i.e. either
   * is_aggregate_only=false, or the row belongs to the caller (self-view).
   * So unlike {@link #project}, developer-subject rows are NEVER folded to
   * subject_type='team' here — their real name is always resolved.
   */
  async #projectHistory(workspaceId: WorkspaceId, row: InsightRow): Promise<ProjectedInsight> {
    const base = {
      id:               row.id,
      period_date:      row.period_date,
      type:             row.type,
      severity:         row.severity,
      body:             row.body,
      confidence:       row.confidence,
      source_data_ref:  row.source_data_ref,
      prompt_key:       row.prompt_key,
      prompt_version:   row.prompt_version,
      manager_feedback: row.manager_feedback,
      created_at:       row.created_at.toISOString(),
    };

    if (row.subject_type === 'developer') {
      const membership = await this.deps.membershipsRepo.findById(row.subject_id as MembershipId, workspaceId);
      const user = membership ? await this.deps.usersRepo.findById(membership.user_id as UserId) : null;
      return {
        ...base,
        subject_type: 'developer',
        subject_id:   row.subject_id,
        subject_name: user?.full_name ?? null,
      };
    }

    if (row.subject_type === 'project') {
      const project = await this.deps.projectsRepo.findById(row.subject_id as ProjectId, workspaceId);
      return {
        ...base,
        subject_type: 'project',
        subject_id:   row.subject_id,
        subject_name: project?.name ?? null,
      };
    }

    return {
      ...base,
      subject_type: 'team',
      subject_id:   row.subject_id,
      subject_name: null,
    };
  }
}

// ---------------------------------------------------------------------------
// Insight History cursor codec (PRD §4.9)
//
// Opaque base64url(JSON) cursor encoding (created_at, id) — matches the
// (created_at DESC, id DESC) ordering of listHistoryForWorkspace, supported
// by insights_workspace_subject_created_idx (migration 0031).
// ---------------------------------------------------------------------------

function encodeHistoryCursor(row: Pick<InsightRow, 'created_at' | 'id'>): string {
  const payload = JSON.stringify({ createdAt: row.created_at.toISOString(), id: row.id });
  return Buffer.from(payload, 'utf8').toString('base64url');
}

function decodeHistoryCursor(cursor: string): { createdAt: string; id: string } {
  try {
    const payload = Buffer.from(cursor, 'base64url').toString('utf8');
    const parsed = JSON.parse(payload) as { createdAt?: unknown; id?: unknown };
    if (typeof parsed.createdAt !== 'string' || typeof parsed.id !== 'string') {
      throw new Error('invalid cursor shape');
    }
    return { createdAt: parsed.createdAt, id: parsed.id };
  } catch {
    throw new AppError('VALIDATION_ERROR', { field: 'cursor', reason: 'invalid cursor' });
  }
}
