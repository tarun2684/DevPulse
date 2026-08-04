/**
 * nl-query.repository.ts — Module 4.7 Manager NL Query (PRD §4.7, migration 0032).
 *
 * Queries metrics aggregate tables ONLY — never raw_events (Rules §4.8,
 * §10.3). All rows returned here are pre-ConsentGuard: callers MUST run
 * every membership_id through ConsentGuard.assertCanView before the row is
 * composed into an LLM prompt (Rules §4.8.1). `nl_query_history` writes are
 * append-only and go through `insertHistory` in the same transaction as the
 * audit_log write (Rules §4.7.1).
 */

import type { DatabaseClient, DatabaseTransaction } from '../../shared/db/types.js';
import type { WorkspaceId, MembershipId, UserId } from '../../shared/types/branded.js';
import type { ProjectId } from '../projects/projects.repository.js';
import type { AuditRepository } from '../audit/audit.repository.js';
import type { ConfidenceLevel, NLAnswer, NLQueryIntentTag } from './llm-provider.interface.js';

/** A single contributor's aggregate for a period — 'contributor' / 'inactivity' intents. */
export interface ContributorAggregateRow {
  membership_id: MembershipId;
  full_name: string;
  total_commits: number;
  lines_added: number;
  lines_removed: number;
  prs_opened: number;
  prs_merged: number;
  active_days: number;
}

/** A project-level velocity/cycle-time aggregate — 'velocity' / 'cycle_time' intents. */
export interface ProjectAggregateRow {
  project_id: ProjectId;
  project_name: string;
  period_start: string;
  period_end: string;
  total_commits: number;
  total_lines_changed: number;
  prs_opened: number;
  prs_merged: number;
  avg_pr_cycle_time_seconds: number | null;
}

export interface NlQueryHistoryRow {
  id: string;
  workspace_id: WorkspaceId;
  manager_membership_id: MembershipId;
  query: string;
  intent: NLQueryIntentTag;
  response: NLAnswer;
  consent_decisions: Record<string, { decision: string; handle: string | null }>;
  confidence: ConfidenceLevel;
  created_at: Date;
}

export interface InsertHistoryInput {
  workspaceId: WorkspaceId;
  managerMembershipId: MembershipId;
  actorUserId: UserId;
  query: string;
  intent: NLQueryIntentTag;
  response: NLAnswer;
  consentDecisions: Record<string, { decision: string; handle: string | null }>;
}

export class NlQueryRepository {
  constructor(private readonly db: DatabaseClient) {}

  /**
   * Resolves a project by fuzzy name match against the query text — used to
   * scope 'velocity' and 'cycle_time' intents to a single project when the
   * manager names one (e.g. "the payment module").
   *
   * @example
   * const project = await repo.findProjectByNameFragment(wsId, 'payment module');
   * // => { id: 'proj-uuid', name: 'Payment Service' } | null
   */
  async findProjectByNameFragment(
    workspaceId: WorkspaceId,
    queryText: string,
    client: DatabaseClient = this.db,
  ): Promise<{ id: ProjectId; name: string } | null> {
    const { rows } = await client.query<{ id: ProjectId; name: string }>(
      `SELECT id, name
       FROM projects
       WHERE workspace_id = $1::uuid
         AND status != 'pending_delete'
         AND $2 ILIKE '%' || name || '%'
       ORDER BY length(name) DESC
       LIMIT 1`,
      [workspaceId, queryText],
    );
    return rows[0] ?? null;
  }

  /**
   * 'contributor' intent: per-developer commit/line/PR totals over
   * [fromDate, toDate], optionally scoped to one project via
   * dev_daily_aggregates' project touch — falls back to workspace-wide
   * dev_weekly_aggregates totals when no project scope is given.
   *
   * @example
   * const rows = await repo.fetchContributorAggregates(wsId, '2026-06-01', '2026-06-12', null);
   */
  async fetchContributorAggregates(
    workspaceId: WorkspaceId,
    fromDate: string,
    toDate: string,
    projectId: ProjectId | null,
    client: DatabaseClient = this.db,
  ): Promise<ContributorAggregateRow[]> {
    if (projectId) {
      const { rows } = await client.query<ContributorAggregateRow & { total_commits: string; lines_added: string; lines_removed: string; prs_opened: string; prs_merged: string; active_days: string }>(
        `SELECT m.id AS membership_id, u.full_name,
                COALESCE(SUM(dda.total_commits), 0)::text AS total_commits,
                COALESCE(SUM(dda.lines_added), 0)::text   AS lines_added,
                COALESCE(SUM(dda.lines_removed), 0)::text AS lines_removed,
                COALESCE(SUM(dda.prs_opened), 0)::text    AS prs_opened,
                COALESCE(SUM(dda.prs_merged), 0)::text    AS prs_merged,
                COUNT(*) FILTER (WHERE dda.total_commits > 0)::text AS active_days
         FROM memberships m
         JOIN users u ON u.id = m.user_id
         JOIN dev_daily_aggregates dda
           ON dda.membership_id = m.id AND dda.workspace_id = m.workspace_id
         JOIN commits c
           ON c.author_membership_id = m.id
          AND c.committed_at::date   = dda.date
         JOIN project_repos pr ON pr.repository_id = c.repository_id AND pr.project_id = $4::uuid
         WHERE m.workspace_id = $1::uuid
           AND m.status       = 'active'
           AND m.role         = 'developer'
           AND dda.date BETWEEN $2::date AND $3::date
         GROUP BY m.id, u.full_name
         HAVING SUM(dda.total_commits) > 0
         ORDER BY SUM(dda.total_commits) DESC`,
        [workspaceId, fromDate, toDate, projectId],
      );
      return rows.map((r) => ({
        ...r,
        total_commits: Number(r.total_commits),
        lines_added: Number(r.lines_added),
        lines_removed: Number(r.lines_removed),
        prs_opened: Number(r.prs_opened),
        prs_merged: Number(r.prs_merged),
        active_days: Number(r.active_days),
      }));
    }

    const { rows } = await client.query<ContributorAggregateRow & { total_commits: string; lines_added: string; lines_removed: string; prs_opened: string; prs_merged: string; active_days: string }>(
      `SELECT m.id AS membership_id, u.full_name,
              COALESCE(SUM(dda.total_commits), 0)::text AS total_commits,
              COALESCE(SUM(dda.lines_added), 0)::text   AS lines_added,
              COALESCE(SUM(dda.lines_removed), 0)::text AS lines_removed,
              COALESCE(SUM(dda.prs_opened), 0)::text    AS prs_opened,
              COALESCE(SUM(dda.prs_merged), 0)::text    AS prs_merged,
              COUNT(*) FILTER (WHERE dda.total_commits > 0)::text AS active_days
       FROM memberships m
       JOIN users u ON u.id = m.user_id
       LEFT JOIN dev_daily_aggregates dda
         ON dda.membership_id = m.id AND dda.workspace_id = m.workspace_id
        AND dda.date BETWEEN $2::date AND $3::date
       WHERE m.workspace_id = $1::uuid
         AND m.status       = 'active'
         AND m.role         = 'developer'
       GROUP BY m.id, u.full_name
       HAVING COALESCE(SUM(dda.total_commits), 0) > 0
       ORDER BY SUM(dda.total_commits) DESC`,
      [workspaceId, fromDate, toDate],
    );
    return rows.map((r) => ({
      ...r,
      total_commits: Number(r.total_commits),
      lines_added: Number(r.lines_added),
      lines_removed: Number(r.lines_removed),
      prs_opened: Number(r.prs_opened),
      prs_merged: Number(r.prs_merged),
      active_days: Number(r.active_days),
    }));
  }

  /**
   * 'inactivity' intent: developers with zero commits in the trailing window,
   * surfaced with their last-known streak_count for context.
   *
   * @example
   * const rows = await repo.fetchInactiveDevelopers(wsId, '2026-06-01', '2026-06-12');
   */
  async fetchInactiveDevelopers(
    workspaceId: WorkspaceId,
    fromDate: string,
    toDate: string,
    client: DatabaseClient = this.db,
  ): Promise<Array<{ membership_id: MembershipId; full_name: string; total_commits: number; lines_added: number; lines_removed: number; prs_opened: number; prs_merged: number; active_days: number }>> {
    const { rows } = await client.query<{ membership_id: MembershipId; full_name: string; total_commits: string; lines_added: string; lines_removed: string; prs_opened: string; prs_merged: string; active_days: string }>(
      `SELECT m.id AS membership_id, u.full_name,
              COALESCE(SUM(dda.total_commits), 0)::text AS total_commits,
              COALESCE(SUM(dda.lines_added), 0)::text   AS lines_added,
              COALESCE(SUM(dda.lines_removed), 0)::text AS lines_removed,
              COALESCE(SUM(dda.prs_opened), 0)::text    AS prs_opened,
              COALESCE(SUM(dda.prs_merged), 0)::text    AS prs_merged,
              COUNT(*) FILTER (WHERE dda.total_commits > 0)::text AS active_days
       FROM memberships m
       JOIN users u ON u.id = m.user_id
       LEFT JOIN dev_daily_aggregates dda
         ON dda.membership_id = m.id AND dda.workspace_id = m.workspace_id
        AND dda.date BETWEEN $2::date AND $3::date
       WHERE m.workspace_id = $1::uuid
         AND m.status       = 'active'
         AND m.role         = 'developer'
       GROUP BY m.id, u.full_name
       HAVING COALESCE(SUM(dda.total_commits), 0) = 0
       ORDER BY u.full_name ASC`,
      [workspaceId, fromDate, toDate],
    );
    return rows.map((r) => ({
      ...r,
      total_commits: Number(r.total_commits),
      lines_added: Number(r.lines_added),
      lines_removed: Number(r.lines_removed),
      prs_opened: Number(r.prs_opened),
      prs_merged: Number(r.prs_merged),
      active_days: Number(r.active_days),
    }));
  }

  /**
   * 'velocity' intent: workspace-wide or project-scoped commit/line totals
   * over weekly periods within [fromDate, toDate], from project_aggregates
   * (period_type='weekly') or, when projectId is null, summed across all
   * projects per week.
   *
   * @example
   * const rows = await repo.fetchVelocityAggregates(wsId, '2026-05-01', '2026-06-12', projectId);
   */
  async fetchVelocityAggregates(
    workspaceId: WorkspaceId,
    fromDate: string,
    toDate: string,
    projectId: ProjectId | null,
    client: DatabaseClient = this.db,
  ): Promise<ProjectAggregateRow[]> {
    if (projectId) {
      const { rows } = await client.query<ProjectAggregateRow & { total_commits: string; total_lines_changed: string; prs_opened: string; prs_merged: string }>(
        `SELECT pa.project_id, p.name AS project_name,
                pa.period_start::text AS period_start, pa.period_end::text AS period_end,
                pa.total_commits::text AS total_commits,
                pa.total_lines_changed::text AS total_lines_changed,
                pa.prs_opened::text AS prs_opened, pa.prs_merged::text AS prs_merged,
                pa.avg_pr_cycle_time_seconds
         FROM project_aggregates pa
         JOIN projects p ON p.id = pa.project_id
         WHERE pa.workspace_id  = $1::uuid
           AND pa.project_id    = $4::uuid
           AND pa.period_type   = 'weekly'
           AND pa.period_start BETWEEN $2::date AND $3::date
         ORDER BY pa.period_start ASC`,
        [workspaceId, fromDate, toDate, projectId],
      );
      return rows.map((r) => ({ ...r, total_commits: Number(r.total_commits), total_lines_changed: Number(r.total_lines_changed), prs_opened: Number(r.prs_opened), prs_merged: Number(r.prs_merged) }));
    }

    const { rows } = await client.query<{ period_start: string; period_end: string; total_commits: string; total_lines_changed: string; prs_opened: string; prs_merged: string; avg_pr_cycle_time_seconds: number | null }>(
      `SELECT pa.period_start::text AS period_start, pa.period_end::text AS period_end,
              SUM(pa.total_commits)::text AS total_commits,
              SUM(pa.total_lines_changed)::text AS total_lines_changed,
              SUM(pa.prs_opened)::text AS prs_opened,
              SUM(pa.prs_merged)::text AS prs_merged,
              AVG(pa.avg_pr_cycle_time_seconds) AS avg_pr_cycle_time_seconds
       FROM project_aggregates pa
       WHERE pa.workspace_id  = $1::uuid
         AND pa.period_type   = 'weekly'
         AND pa.period_start BETWEEN $2::date AND $3::date
       GROUP BY pa.period_start, pa.period_end
       ORDER BY pa.period_start ASC`,
      [workspaceId, fromDate, toDate],
    );
    return rows.map((r) => ({
      project_id: '' as ProjectId,
      project_name: 'All projects',
      period_start: r.period_start,
      period_end: r.period_end,
      total_commits: Number(r.total_commits),
      total_lines_changed: Number(r.total_lines_changed),
      prs_opened: Number(r.prs_opened),
      prs_merged: Number(r.prs_merged),
      avg_pr_cycle_time_seconds: r.avg_pr_cycle_time_seconds,
    }));
  }

  /**
   * 'cycle_time' intent: PR cycle-time aggregates over weekly periods —
   * same source table as velocity, distinct method for clarity/intent
   * traceability in tests and the prompt template.
   *
   * @example
   * const rows = await repo.fetchCycleTimeAggregates(wsId, '2026-05-01', '2026-06-12', null);
   */
  async fetchCycleTimeAggregates(
    workspaceId: WorkspaceId,
    fromDate: string,
    toDate: string,
    projectId: ProjectId | null,
    client: DatabaseClient = this.db,
  ): Promise<ProjectAggregateRow[]> {
    return this.fetchVelocityAggregates(workspaceId, fromDate, toDate, projectId, client);
  }

  // ---------------------------------------------------------------------------
  // nl_query_history
  // ---------------------------------------------------------------------------

  /**
   * Persists the query, scrubbed response, and consent_decisions audit
   * trail, and writes audit_log in the SAME transaction (Rules §4.7.1,
   * §13.8) — the highest-risk individual-data write path in the product.
   *
   * @example
   * await withTx(async (tx) => {
   *   await repo.insertHistory({ workspaceId, managerMembershipId, query, intent, response, consentDecisions }, auditRepo, tx);
   * });
   */
  async insertHistory(
    input: InsertHistoryInput,
    auditRepo: AuditRepository,
    tx: DatabaseClient,
  ): Promise<NlQueryHistoryRow> {
    const { rows } = await tx.query<NlQueryHistoryRow & { response: unknown; consent_decisions: unknown }>(
      `INSERT INTO nl_query_history
         (workspace_id, manager_membership_id, query, intent, response, consent_decisions, confidence)
       VALUES ($1::uuid, $2::uuid, $3::text, $4::text, $5::jsonb, $6::jsonb, $7::text)
       RETURNING id, workspace_id, manager_membership_id, query, intent, response, consent_decisions, confidence, created_at`,
      [
        input.workspaceId,
        input.managerMembershipId,
        input.query,
        input.intent,
        JSON.stringify(input.response),
        JSON.stringify(input.consentDecisions),
        input.response.confidence,
      ],
    );
    const row = rows[0];
    if (!row) throw new Error('nl_query_history insert returned no row — invariant violation');

    await auditRepo.insert(
      {
        workspaceId: input.workspaceId,
        actorUserId: input.actorUserId,
        actionType: 'nl_query.submitted',
        targetType: 'nl_query_history',
        targetId: row.id,
        priorState: null,
        newState: null,
        metadata: {
          managerMembershipId: input.managerMembershipId,
          intent: input.intent,
          consentDecisions: input.consentDecisions,
        },
      },
      tx,
    );

    return { ...row, response: row.response as NLAnswer, consent_decisions: row.consent_decisions as NlQueryHistoryRow['consent_decisions'] };
  }

  /**
   * @example
   * const { items, nextCursor } = await repo.listHistoryForManager(wsId, managerMembershipId, 20, null);
   */
  async listHistoryForManager(
    workspaceId: WorkspaceId,
    managerMembershipId: MembershipId,
    pageSize: number,
    cursorCreatedAt: string | null,
    client: DatabaseClient = this.db,
  ): Promise<NlQueryHistoryRow[]> {
    const { rows } = await client.query<NlQueryHistoryRow & { response: unknown; consent_decisions: unknown }>(
      `SELECT id, workspace_id, manager_membership_id, query, intent, response, consent_decisions, confidence, created_at
       FROM nl_query_history
       WHERE workspace_id            = $1::uuid
         AND manager_membership_id   = $2::uuid
         AND ($3::timestamptz IS NULL OR created_at < $3::timestamptz)
       ORDER BY created_at DESC
       LIMIT $4::int`,
      [workspaceId, managerMembershipId, cursorCreatedAt, pageSize],
    );
    return rows.map((r) => ({ ...r, response: r.response as NLAnswer, consent_decisions: r.consent_decisions as NlQueryHistoryRow['consent_decisions'] }));
  }
}

export type { DatabaseTransaction };
