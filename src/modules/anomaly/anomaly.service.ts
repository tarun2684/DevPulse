/**
 * anomaly.service.ts — Module 8 entry point + §8.5 read/ack/rules surface.
 *
 * recordAnomaly() is the SOLE write entry point for Module 8.1-8.4 detector
 * workers (inactivity, unusual activity, PR anomalies, project anomalies —
 * not implemented in this change; this method is their contract). It
 * inserts the anomaly row, commits, THEN invokes the §8.5 routing engine
 * (Rules §5.4.3 — no external I/O inside the DB transaction; routing's
 * email/notification writes happen strictly after commit).
 *
 * list/getDetail apply ConsentGuard projection for subject_type='developer'
 * rows before returning to the controller (Rules §4.2/§4.3) — non-consented
 * developer subjects are folded to an anonymized shape, never filtered out
 * entirely, matching the PRD §8.5 instruction: "non-consented developer
 * appear anonymized in the response" (not omitted, unlike Insight History's
 * filter-out behavior).
 */

import type {
  AnomalyRepository,
  AnomalyRow,
  AnomalySeverity,
  AnomalySubjectType,
  AnomalyType,
  InsertAnomalyInput,
  ListAnomaliesFilters,
  AnomalyRulesRow,
  UpdateAnomalyRulesInput,
} from './anomaly.repository.js';
import type { AnomalyNotificationRouter } from './anomaly-notification.router.js';
import type { ConsentGuard, ViewerContext } from '../consent/consent.guard.js';
import type { AuditRepository } from '../audit/audit.repository.js';
import type { DatabaseTransaction } from '../../shared/db/types.js';
import type { WorkspaceId, UserId, MembershipId } from '../../shared/types/branded.js';
import { toMembershipId } from '../../shared/types/branded.js';
import { AppError } from '../../shared/errors/codes.js';

export interface AnomalyServiceDeps {
  anomalyRepo:       AnomalyRepository;
  notificationRouter: AnomalyNotificationRouter;
  consentGuard:       ConsentGuard;
  auditRepo:          AuditRepository;
  withTransaction:    DatabaseTransaction;
  logger: {
    error: (m: string, ctx?: object) => void;
  };
}

/** Anomaly shape returned to controllers — `subject_id`/implicit name redaction handled by caller projection. */
export interface AnomalyListItem extends AnomalyRow {
  /** True when subject_type='developer' and the viewer lacks consent — controller MUST NOT surface subject_id verbatim in this case beyond what ConsentGuard allows; the projection itself is applied in the controller layer using buildDecisionMap (Rules §4.2.1). */
  is_aggregate_only: boolean;
}

export class AnomalyService {
  constructor(private readonly deps: AnomalyServiceDeps) {}

  /**
   * Records a new anomaly detection and routes it per §8.5. This is the
   * ONLY write path 8.1-8.4 detector workers should call.
   *
   * @example
   * await anomalyService.recordAnomaly({
   *   workspaceId, type: 'force_push', severity: 'critical',
   *   subjectType: 'developer', subjectId: membershipId,
   *   detail: { branch: 'main', commitSha: 'a1b2c3d' },
   * });
   */
  async recordAnomaly(input: InsertAnomalyInput): Promise<AnomalyRow> {
    const anomaly = await this.deps.anomalyRepo.insertAnomaly(input);
    await this.#route(anomaly);
    return anomaly;
  }

  /**
   * For detectors whose underlying condition can persist across multiple
   * runs (e.g. an ongoing inactivity streak, Module 8.1) — updates the
   * existing OPEN (unacknowledged) anomaly of the same (type, subject)
   * in place instead of inserting a new row every run, and does NOT
   * re-invoke the §8.5 notification router (the condition was already
   * routed once; refreshing `detail` is not a new event). If no open
   * anomaly exists for this (type, subject), behaves exactly like
   * {@link recordAnomaly} — inserts fresh and routes.
   *
   * @example
   * await anomalyService.refreshOrRecordAnomaly({
   *   workspaceId, type: 'inactivity', severity: 'warning',
   *   subjectType: 'developer', subjectId: membershipId,
   *   detail: { consecutive_days: 4, last_active_date: '2026-06-15' },
   * });
   */
  async refreshOrRecordAnomaly(input: InsertAnomalyInput): Promise<AnomalyRow> {
    const existing = await this.deps.anomalyRepo.findOpenAnomaly(
      input.workspaceId, input.type, input.subjectType, input.subjectId,
    );

    if (existing) {
      return this.deps.anomalyRepo.refreshDetail(
        existing.id, input.workspaceId, input.detail, input.detectedAt ?? new Date(),
      );
    }

    return this.recordAnomaly(input);
  }

  /**
   * Public entry point for callers that wrote an anomaly row through their
   * OWN repository method (e.g. ProjectAnomalyRepository.upsertAnomaly,
   * Module 8.4, which uses a single-statement DB-level ON CONFLICT instead
   * of going through {@link recordAnomaly}) and need to invoke the §8.5
   * routing engine afterward — but ONLY for a fresh insert, never for a
   * refresh of an already-routed open anomaly (routing is for new events).
   *
   * @example
   * const anomaly = await anomalyRepo.findOpenAnomaly(wsId, 'project_inactivity', 'project', projectId);
   * if (anomaly && wasInsert) await anomalyService.routeExisting(anomaly);
   */
  async routeExisting(anomaly: AnomalyRow): Promise<void> {
    await this.#route(anomaly);
  }

  async #route(anomaly: AnomalyRow): Promise<void> {
    // Rules §5.4.3 — external I/O (notification fan-out, email send) only
    // after the insert is committed, never inside the same transaction.
    const rules = await this.deps.anomalyRepo.getRules(anomaly.workspace_id);
    if (!rules) {
      this.deps.logger.error('anomaly.rules_missing', { workspaceId: anomaly.workspace_id });
      return; // degrade — anomaly is still recorded and queryable
    }

    try {
      await this.deps.notificationRouter.route(anomaly, rules);
    } catch (err) {
      // Rules §8.4.6 — never swallow silently. Routing failure must not lose
      // the anomaly record itself (already committed) nor crash the caller
      // (a detector worker mid-batch) — log and continue.
      this.deps.logger.error('anomaly.routing_failed', {
        anomalyId: anomaly.id,
        error:     err instanceof Error ? err.message : String(err),
      });
    }
  }

  /**
   * GET /anomalies — paginated list. Applies ConsentGuard for
   * subject_type='developer' rows: aggregate_only rows have subject_id
   * nulled in the response shape (controller layer) but are NOT omitted
   * (PRD §8.5 explicit instruction — anonymized, not filtered).
   *
   * @example
   * const { items, isAggregateOnly } = await anomalyService.list(viewer, wsId, { severity: 'warning', pageSize: 20 });
   */
  async list(
    viewer: ViewerContext,
    workspaceId: WorkspaceId,
    filters: ListAnomaliesFilters,
  ): Promise<{ items: AnomalyRow[]; aggregateOnlyIds: Set<string> }> {
    const rows = await this.deps.anomalyRepo.listForWorkspace(workspaceId, filters);

    const developerSubjectIds = rows
      .filter((r) => r.subject_type === 'developer')
      .map((r) => toMembershipId(r.subject_id));

    const decisionMap = await this.deps.consentGuard.buildDecisionMap(
      viewer,
      developerSubjectIds,
      'metrics',
    );

    const aggregateOnlyIds = new Set<string>();
    for (const row of rows) {
      if (row.subject_type !== 'developer') continue;
      const decision = decisionMap.get(toMembershipId(row.subject_id));
      if (decision !== 'full') aggregateOnlyIds.add(row.id);
    }

    return { items: rows, aggregateOnlyIds };
  }

  /**
   * GET /memberships/:id/anomalies — developer's own anomaly self-view
   * (PRD §8.1/§9). No ConsentGuard call: "a developer can ONLY see their
   * own data" (Rules §4.2.1, consent enforcement master flow) is an access
   * boundary enforced by the CONTROLLER (the path membershipId must equal
   * the caller's own membership — verified before this method is invoked),
   * not a consent decision; a developer always sees their own anomalies in
   * full regardless of their own consent state.
   *
   * @example
   * const { items } = await anomalyService.listMine(wsId, membershipId, { pageSize: 20 });
   */
  async listMine(
    workspaceId: WorkspaceId,
    membershipId: MembershipId,
    filters: Omit<ListAnomaliesFilters, 'subjectType' | 'subjectId'>,
  ): Promise<{ items: AnomalyRow[] }> {
    const rows = await this.deps.anomalyRepo.listForWorkspace(workspaceId, {
      ...filters,
      subjectType: 'developer',
      subjectId:   membershipId,
    });
    return { items: rows };
  }

  /**
   * GET /anomalies/:id — full detail with the same consent rules as list().
   *
   * @example
   * const { anomaly, isAggregateOnly } = await anomalyService.getDetail(viewer, wsId, anomalyId);
   */
  async getDetail(
    viewer: ViewerContext,
    workspaceId: WorkspaceId,
    anomalyId: string,
  ): Promise<{ anomaly: AnomalyRow; isAggregateOnly: boolean }> {
    const anomaly = await this.deps.anomalyRepo.findById(workspaceId, anomalyId);
    if (!anomaly) throw new AppError('ANOMALY_NOT_FOUND', { anomalyId });

    let isAggregateOnly = false;
    if (anomaly.subject_type === 'developer') {
      const checked = await this.deps.consentGuard.assertCanView(
        viewer,
        toMembershipId(anomaly.subject_id),
        'metrics',
      ).catch((err) => {
        if (err instanceof AppError && (err.code === 'CONSENT_NOT_GRANTED' || err.code === 'TRACKING_PAUSED')) {
          return null;
        }
        throw err;
      });
      isAggregateOnly = checked === null || checked.decision === 'aggregate_only';
    }

    return { anomaly, isAggregateOnly };
  }

  /**
   * POST /anomalies/:id/acknowledge.
   *
   * @example
   * await anomalyService.acknowledge(wsId, anomalyId, actorUserId);
   */
  async acknowledge(workspaceId: WorkspaceId, anomalyId: string, actorUserId: UserId): Promise<AnomalyRow> {
    return this.deps.withTransaction(async (tx) => {
      const row = await this.deps.anomalyRepo.acknowledge({ anomalyId, workspaceId, actorUserId }, this.deps.auditRepo, tx);
      if (!row) {
        const existing = await this.deps.anomalyRepo.findById(workspaceId, anomalyId, tx);
        if (!existing) throw new AppError('ANOMALY_NOT_FOUND', { anomalyId });
        throw new AppError('ANOMALY_ALREADY_ACKNOWLEDGED', { anomalyId });
      }
      return row;
    });
  }

  /**
   * GET /workspaces/:id/anomaly-rules.
   *
   * @example
   * const rules = await anomalyService.getRules(wsId);
   */
  async getRules(workspaceId: WorkspaceId): Promise<AnomalyRulesRow> {
    const rules = await this.deps.anomalyRepo.getRules(workspaceId);
    if (!rules) throw new AppError('NOT_FOUND', { resource: 'anomaly_rules', workspaceId });
    return rules;
  }

  /**
   * PATCH /workspaces/:id/anomaly-rules. Writes audit_log in the SAME
   * transaction as the update (Rules §4.7.1).
   *
   * @example
   * await anomalyService.updateRules(wsId, actorUserId, { inactivityDays: 3 });
   */
  async updateRules(workspaceId: WorkspaceId, actorUserId: UserId, patch: UpdateAnomalyRulesInput): Promise<AnomalyRulesRow> {
    return this.deps.withTransaction((tx) =>
      this.deps.anomalyRepo.updateRules({ workspaceId, actorUserId, patch }, this.deps.auditRepo, tx),
    );
  }
}

export type { AnomalySeverity, AnomalySubjectType, AnomalyType };
