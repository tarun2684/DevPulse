/**
 * anomaly.repository.ts — Module 8 (Anomaly Detection) + §8.5 (Anomaly
 * Notification), migration 0045/0046.
 *
 * Persists rule-based anomaly detections (written by Module 8.1-8.4
 * detector workers via {@link AnomalyService.recordAnomaly}) and serves the
 * §8.5 read surfaces: paginated anomaly log, detail, acknowledge, and rule
 * configuration.
 *
 * Computed for ALL subjects regardless of consent (compute/read split,
 * Rules §4.10.1) — the SERVICE layer applies ConsentGuard projection for
 * subject_type='developer' rows before returning to controllers; this
 * repository returns raw rows only.
 */

import type { DatabaseClient } from '../../shared/db/types.js';
import type { WorkspaceId, UserId } from '../../shared/types/branded.js';
import type { AuditRepository } from '../audit/audit.repository.js';

export type AnomalyType =
  | 'inactivity'
  | 'force_push'
  | 'large_diff'
  | 'outside_hours'
  | 'file_deletion_spike'
  | 'revert_commit'
  | 'pr_stale'
  | 'pr_complex'
  | 'pr_merged_without_review'
  | 'pr_closed_no_merge'
  | 'pr_merge_conflict_detected'
  | 'project_inactivity'
  | 'project_concentration_risk'
  | 'project_contributor_drop'
  // Module 15.3 — Team Health Bottleneck Detection
  | 'workflow_stuck_prs'
  | 'review_bottleneck'
  | 'critical_project_single_contributor';

export type AnomalySeverity   = 'info' | 'warning' | 'critical';
export type AnomalySubjectType = 'developer' | 'project' | 'workspace' | 'pull_request';

export interface AnomalyRow {
  id:                      string;
  workspace_id:            WorkspaceId;
  type:                    AnomalyType;
  severity:                AnomalySeverity;
  subject_type:            AnomalySubjectType;
  subject_id:              string;
  detail:                  Record<string, unknown>;
  acknowledged:            boolean;
  acknowledged_by_user_id: string | null;
  acknowledged_at:         Date | null;
  detected_at:             Date;
  created_at:              Date;
}

export interface InsertAnomalyInput {
  workspaceId: WorkspaceId;
  type:        AnomalyType;
  severity:    AnomalySeverity;
  subjectType: AnomalySubjectType;
  /** MembershipId for 'developer', ProjectId for 'project', WorkspaceId for 'workspace'. */
  subjectId:   string;
  detail:      Record<string, unknown>;
  /** Defaults to now() when omitted (e.g. backfilled detection runs may pass an explicit timestamp). */
  detectedAt?: Date;
}

export interface ListAnomaliesFilters {
  severity?:    AnomalySeverity;
  type?:        AnomalyType;
  subjectType?: AnomalySubjectType;
  subjectId?:   string;
  acknowledged?: boolean;
  fromDate?:    string; // ISO timestamp
  toDate?:      string; // ISO timestamp
  cursor?:      string; // anomaly UUID, exclusive
  pageSize:     number;
}

export interface AnomalyRulesRow {
  workspace_id:          WorkspaceId;
  inactivity_days:       number;
  pr_stale_hours:        number;
  large_diff_multiplier: number;
  immediate_alert_types: AnomalyType[];
  created_at:            Date;
  updated_at:            Date;
}

export interface UpdateAnomalyRulesInput {
  inactivityDays?:        number;
  prStaleHours?:          number;
  largeDiffMultiplier?:   number;
  immediateAlertTypes?:   AnomalyType[];
}

export class AnomalyRepository {
  constructor(private readonly db: DatabaseClient) {}

  /**
   * Inserts one anomaly row. Called by Module 8.1-8.4 detector workers via
   * {@link AnomalyService.recordAnomaly} — never called directly by
   * controllers.
   *
   * @example
   * await repo.insertAnomaly({
   *   workspaceId, type: 'force_push', severity: 'critical',
   *   subjectType: 'developer', subjectId: membershipId,
   *   detail: { branch: 'main', commitSha: 'a1b2c3d' },
   * });
   */
  async insertAnomaly(input: InsertAnomalyInput, client: DatabaseClient = this.db): Promise<AnomalyRow> {
    const { rows } = await client.query<AnomalyRow>(
      `INSERT INTO anomalies (
         workspace_id, type, severity, subject_type, subject_id, detail, detected_at
       ) VALUES ($1::uuid, $2::text, $3::text, $4::text, $5::uuid, $6::jsonb, COALESCE($7::timestamptz, now()))
       RETURNING id, workspace_id, type, severity, subject_type, subject_id::text AS subject_id,
                 detail, acknowledged, acknowledged_by_user_id::text AS acknowledged_by_user_id,
                 acknowledged_at, detected_at, created_at`,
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
    if (!row) throw new Error('anomalies insert returned no row — invariant violation');
    return row;
  }

  /**
   * Paginated anomaly log (PRD §8.5 GET /anomalies), newest first.
   *
   * @example
   * const rows = await repo.listForWorkspace(wsId, { severity: 'warning', pageSize: 20 });
   */
  async listForWorkspace(
    workspaceId: WorkspaceId,
    filters: ListAnomaliesFilters,
    client: DatabaseClient = this.db,
  ): Promise<AnomalyRow[]> {
    const { rows } = await client.query<AnomalyRow>(
      `SELECT id, workspace_id, type, severity, subject_type, subject_id::text AS subject_id,
              detail, acknowledged, acknowledged_by_user_id::text AS acknowledged_by_user_id,
              acknowledged_at, detected_at, created_at
       FROM anomalies
       WHERE workspace_id           = $1::uuid
         AND ($2::text        IS NULL OR severity     = $2::text)
         AND ($3::text        IS NULL OR type         = $3::text)
         AND ($4::text        IS NULL OR subject_type = $4::text)
         AND ($5::uuid        IS NULL OR subject_id   = $5::uuid)
         AND ($6::boolean     IS NULL OR acknowledged = $6::boolean)
         AND ($7::timestamptz IS NULL OR detected_at >= $7::timestamptz)
         AND ($8::timestamptz IS NULL OR detected_at <= $8::timestamptz)
         AND ($9::uuid        IS NULL OR id < $9::uuid)
       ORDER BY id DESC
       LIMIT LEAST($10::integer, 100)`,
      [
        workspaceId,
        filters.severity     ?? null,
        filters.type         ?? null,
        filters.subjectType  ?? null,
        filters.subjectId    ?? null,
        filters.acknowledged ?? null,
        filters.fromDate     ?? null,
        filters.toDate       ?? null,
        filters.cursor       ?? null,
        filters.pageSize,
      ],
    );
    return rows;
  }

  /**
   * Finds the most recent UNACKNOWLEDGED anomaly of a given type for a
   * subject — used by detectors (e.g. inactivity, Module 8.1) whose
   * underlying condition can persist across multiple daily check runs, to
   * decide "update the existing open anomaly" vs. "insert a new one"
   * rather than writing a fresh row every single day a streak continues.
   *
   * @example
   * const open = await repo.findOpenAnomaly(wsId, 'inactivity', 'developer', membershipId);
   */
  async findOpenAnomaly(
    workspaceId: WorkspaceId,
    type: AnomalyType,
    subjectType: AnomalySubjectType,
    subjectId: string,
    client: DatabaseClient = this.db,
  ): Promise<AnomalyRow | null> {
    const { rows } = await client.query<AnomalyRow>(
      `SELECT id, workspace_id, type, severity, subject_type, subject_id::text AS subject_id,
              detail, acknowledged, acknowledged_by_user_id::text AS acknowledged_by_user_id,
              acknowledged_at, detected_at, created_at
       FROM anomalies
       WHERE workspace_id  = $1::uuid
         AND type          = $2::text
         AND subject_type  = $3::text
         AND subject_id    = $4::uuid
         AND acknowledged   = FALSE
       ORDER BY detected_at DESC
       LIMIT 1`,
      [workspaceId, type, subjectType, subjectId],
    );
    return rows[0] ?? null;
  }

  /**
   * Updates an existing anomaly's `detail` and `detected_at` in place — used
   * to refresh an ongoing detection (e.g. a still-active inactivity streak)
   * without inserting a duplicate row each time the detector re-runs.
   *
   * @example
   * await repo.refreshDetail(anomalyId, wsId, { consecutive_days: 4, last_active_date: '2026-06-15' });
   */
  async refreshDetail(
    anomalyId: string,
    workspaceId: WorkspaceId,
    detail: Record<string, unknown>,
    detectedAt: Date,
    client: DatabaseClient = this.db,
  ): Promise<AnomalyRow> {
    const { rows } = await client.query<AnomalyRow>(
      `UPDATE anomalies
       SET detail = $3::jsonb, detected_at = $4::timestamptz
       WHERE id = $1::uuid AND workspace_id = $2::uuid
       RETURNING id, workspace_id, type, severity, subject_type, subject_id::text AS subject_id,
                 detail, acknowledged, acknowledged_by_user_id::text AS acknowledged_by_user_id,
                 acknowledged_at, detected_at, created_at`,
      [anomalyId, workspaceId, JSON.stringify(detail), detectedAt],
    );
    const row = rows[0];
    if (!row) throw new Error('anomalies refreshDetail returned no row — invariant violation');
    return row;
  }

  /**
   * @example
   * const anomaly = await repo.findById(wsId, anomalyId);
   */
  async findById(workspaceId: WorkspaceId, anomalyId: string, client: DatabaseClient = this.db): Promise<AnomalyRow | null> {
    const { rows } = await client.query<AnomalyRow>(
      `SELECT id, workspace_id, type, severity, subject_type, subject_id::text AS subject_id,
              detail, acknowledged, acknowledged_by_user_id::text AS acknowledged_by_user_id,
              acknowledged_at, detected_at, created_at
       FROM anomalies
       WHERE id = $1::uuid AND workspace_id = $2::uuid`,
      [anomalyId, workspaceId],
    );
    return rows[0] ?? null;
  }

  /**
   * Acknowledges an anomaly and writes audit_log in the SAME transaction
   * (Rules §4.7.1). Returns null if the anomaly does not exist or is already
   * acknowledged (caller maps to ANOMALY_NOT_FOUND / ANOMALY_ALREADY_ACKNOWLEDGED).
   *
   * @example
   * await repo.acknowledge({ anomalyId, workspaceId, actorUserId }, auditRepo, tx);
   */
  async acknowledge(
    input: { anomalyId: string; workspaceId: WorkspaceId; actorUserId: UserId },
    auditRepo: AuditRepository,
    tx: DatabaseClient,
  ): Promise<AnomalyRow | null> {
    const { rows } = await tx.query<AnomalyRow>(
      `UPDATE anomalies
       SET acknowledged = TRUE, acknowledged_by_user_id = $3::uuid, acknowledged_at = now()
       WHERE id = $1::uuid AND workspace_id = $2::uuid AND acknowledged = FALSE
       RETURNING id, workspace_id, type, severity, subject_type, subject_id::text AS subject_id,
                 detail, acknowledged, acknowledged_by_user_id::text AS acknowledged_by_user_id,
                 acknowledged_at, detected_at, created_at`,
      [input.anomalyId, input.workspaceId, input.actorUserId],
    );
    const row = rows[0];
    if (!row) return null;

    await auditRepo.insert(
      {
        workspaceId: input.workspaceId,
        actorUserId: input.actorUserId,
        actionType:  'anomaly.acknowledged',
        targetType:  'anomaly',
        targetId:    input.anomalyId,
        priorState:  { acknowledged: false },
        newState:    { acknowledged: true },
        metadata:    { type: row.type, severity: row.severity, subject_type: row.subject_type },
      },
      tx,
    );

    return row;
  }

  // ---------------------------------------------------------------------------
  // anomaly_rules
  // ---------------------------------------------------------------------------

  /**
   * @example
   * const rules = await repo.getRules(wsId);
   */
  async getRules(workspaceId: WorkspaceId, client: DatabaseClient = this.db): Promise<AnomalyRulesRow | null> {
    const { rows } = await client.query<AnomalyRulesRow>(
      `SELECT workspace_id, inactivity_days, pr_stale_hours, large_diff_multiplier,
              immediate_alert_types, created_at, updated_at
       FROM anomaly_rules
       WHERE workspace_id = $1::uuid`,
      [workspaceId],
    );
    return rows[0] ?? null;
  }

  /**
   * Updates anomaly_rules and writes audit_log in the SAME transaction
   * (Rules §4.7.1). Uses INSERT...ON CONFLICT so a workspace missing its
   * backfilled row (edge case) still succeeds (Rules §5.2.5).
   *
   * @example
   * await repo.updateRules({
   *   workspaceId, actorUserId,
   *   patch: { inactivityDays: 3, immediateAlertTypes: ['force_push'] },
   * }, auditRepo, tx);
   */
  async updateRules(
    input: { workspaceId: WorkspaceId; actorUserId: UserId; patch: UpdateAnomalyRulesInput },
    auditRepo: AuditRepository,
    tx: DatabaseClient,
  ): Promise<AnomalyRulesRow> {
    const prior = await this.getRules(input.workspaceId, tx);

    const { rows } = await tx.query<AnomalyRulesRow>(
      `INSERT INTO anomaly_rules (workspace_id, inactivity_days, pr_stale_hours, large_diff_multiplier, immediate_alert_types, updated_at)
       VALUES (
         $1::uuid,
         COALESCE($2::smallint, 2),
         COALESCE($3::smallint, 72),
         COALESCE($4::numeric, 10.0),
         COALESCE($5::text[], ARRAY['force_push', 'pr_merged_without_review']),
         now()
       )
       ON CONFLICT (workspace_id) DO UPDATE SET
         inactivity_days       = COALESCE($2::smallint, anomaly_rules.inactivity_days),
         pr_stale_hours        = COALESCE($3::smallint, anomaly_rules.pr_stale_hours),
         large_diff_multiplier = COALESCE($4::numeric,  anomaly_rules.large_diff_multiplier),
         immediate_alert_types = COALESCE($5::text[],   anomaly_rules.immediate_alert_types),
         updated_at             = now()
       RETURNING workspace_id, inactivity_days, pr_stale_hours, large_diff_multiplier,
                 immediate_alert_types, created_at, updated_at`,
      [
        input.workspaceId,
        input.patch.inactivityDays      ?? null,
        input.patch.prStaleHours        ?? null,
        input.patch.largeDiffMultiplier ?? null,
        input.patch.immediateAlertTypes ?? null,
      ],
    );
    const row = rows[0];
    if (!row) throw new Error('anomaly_rules upsert returned no row — invariant violation');

    await auditRepo.insert(
      {
        workspaceId: input.workspaceId,
        actorUserId: input.actorUserId,
        actionType:  'anomaly_rules.updated',
        targetType:  'anomaly_rules',
        targetId:    input.workspaceId,
        priorState:  prior ? { ...prior } : null,
        newState:    { ...row },
        metadata:    {},
      },
      tx,
    );

    return row;
  }
}
