/**
 * GdprRepository — SQL layer for Module 14.6 Privacy and Compliance.
 *
 * Tables owned:
 *   gdpr_requests       — GDPR Art.17 (deletion) and Art.20 (export) requests
 *   dpa_acknowledgements — per-workspace DPA version acknowledgements
 *
 * Rules:
 *   §5.1  — SQL inline per project pattern (no ORM)
 *   §7.8  — no business logic
 *   §5.2.1 — all parameters positional ($1, $2, …)
 */

import type { DatabaseClient } from '../../shared/db/types.js';
import type { UserId }         from '../../shared/types/branded.js';

// ── Row types ─────────────────────────────────────────────────────────────────

export interface GdprRequestRow {
  id:            string;
  user_id:       string | null;
  workspace_id:  string | null;
  kind:          'export' | 'deletion';
  status:        'received' | 'running' | 'complete' | 'failed';
  artifact_url:  string | null;
  sla_deadline:  Date;
  requested_at:  Date;
  started_at:    Date | null;
  completed_at:  Date | null;
  error:         string | null;
  notes:         string | null;
}

export interface DpaAcknowledgementRow {
  id:              string;
  workspace_id:    string;
  admin_user_id:   string;
  dpa_version:     string;
  acknowledged_at: Date;
}

// ── Repository ────────────────────────────────────────────────────────────────

export class GdprRepository {
  constructor(private readonly db: DatabaseClient) {}

  // ── gdpr_requests ─────────────────────────────────────────────────────────

  /** Inserts a new GDPR request in status='received'. */
  async insertRequest(
    input: {
      userId:      string;
      workspaceId: string | null;
      kind:        'export' | 'deletion';
      slaDeadline: Date;
      notes?:      string;
    },
    tx: DatabaseClient,
  ): Promise<GdprRequestRow> {
    const { rows } = await tx.query<GdprRequestRow>(
      `INSERT INTO gdpr_requests
         (user_id, workspace_id, kind, status, sla_deadline, notes)
       VALUES ($1::uuid, $2::uuid, $3::text, 'received', $4::timestamptz, $5::text)
       RETURNING *`,
      [input.userId, input.workspaceId, input.kind, input.slaDeadline, input.notes ?? null],
    );
    return rows[0]!;
  }

  /** Finds all GDPR requests for a user, newest first. */
  async findAllForUser(
    userId: UserId,
    client: DatabaseClient = this.db,
  ): Promise<GdprRequestRow[]> {
    const { rows } = await client.query<GdprRequestRow>(
      `SELECT * FROM gdpr_requests
       WHERE user_id = $1::uuid
       ORDER BY requested_at DESC`,
      [userId],
    );
    return rows;
  }

  /** Finds a single GDPR request by id, scoped to the user. */
  async findByIdForUser(
    id:     string,
    userId: UserId,
    client: DatabaseClient = this.db,
  ): Promise<GdprRequestRow | null> {
    const { rows } = await client.query<GdprRequestRow>(
      `SELECT * FROM gdpr_requests
       WHERE id = $1::uuid AND user_id = $2::uuid`,
      [id, userId],
    );
    return rows[0] ?? null;
  }

  /**
   * Finds the most recent request of the given kind for a user.
   * Used for rate-limit checks: if requested_at > cutoff → reject.
   */
  async findLatestForUser(
    userId: UserId,
    kind:   'export' | 'deletion',
    client: DatabaseClient = this.db,
  ): Promise<GdprRequestRow | null> {
    const { rows } = await client.query<GdprRequestRow>(
      `SELECT * FROM gdpr_requests
       WHERE user_id = $1::uuid AND kind = $2::text
       ORDER BY requested_at DESC
       LIMIT 1`,
      [userId, kind],
    );
    return rows[0] ?? null;
  }

  /** Marks request status='running' and records started_at. */
  async markRunning(id: string, tx: DatabaseClient): Promise<void> {
    await tx.query(
      `UPDATE gdpr_requests
       SET status     = 'running',
           started_at = now()
       WHERE id = $1::uuid`,
      [id],
    );
  }

  /** Marks request status='complete', stores artifact URL and completed_at. */
  async markComplete(
    id:          string,
    artifactUrl: string | null,
    tx:          DatabaseClient,
  ): Promise<void> {
    await tx.query(
      `UPDATE gdpr_requests
       SET status       = 'complete',
           artifact_url = $2::text,
           completed_at = now()
       WHERE id = $1::uuid`,
      [id, artifactUrl],
    );
  }

  /** Marks request status='failed', stores error message. */
  async markFailed(
    id:    string,
    error: string,
    tx:    DatabaseClient,
  ): Promise<void> {
    await tx.query(
      `UPDATE gdpr_requests
       SET status       = 'failed',
           completed_at = now(),
           error        = $2::text
       WHERE id = $1::uuid`,
      [id, error],
    );
  }

  /**
   * Returns requests approaching their SLA deadline.
   * Used by the daily gdpr.sla_check worker.
   * Returns rows where status IN ('received', 'running') AND sla_deadline < now() + warnDays.
   */
  async findApproachingSla(
    warnDays: number,
    client:   DatabaseClient = this.db,
  ): Promise<GdprRequestRow[]> {
    const { rows } = await client.query<GdprRequestRow>(
      `SELECT * FROM gdpr_requests
       WHERE status IN ('received', 'running')
         AND sla_deadline < now() + ($1::int * interval '1 day')
       ORDER BY sla_deadline ASC`,
      [warnDays],
    );
    return rows;
  }

  // ── Admin surface ─────────────────────────────────────────────────────────

  /**
   * Returns pending deletion requests for users who are members of the given workspace.
   * Used by admins to prepare for deletion processing.
   */
  async findPendingDeletionsForWorkspace(
    workspaceId: string,
    client:      DatabaseClient = this.db,
  ): Promise<GdprRequestRow[]> {
    const { rows } = await client.query<GdprRequestRow>(
      `SELECT gr.*
       FROM gdpr_requests gr
       INNER JOIN memberships m
         ON m.user_id = gr.user_id
        AND m.workspace_id = $1::uuid
       WHERE gr.kind   = 'deletion'
         AND gr.status IN ('received', 'running')
       ORDER BY gr.sla_deadline ASC`,
      [workspaceId],
    );
    return rows;
  }

  // ── dpa_acknowledgements ──────────────────────────────────────────────────

  /** Records a workspace admin's acknowledgement of the DPA. */
  async insertDpaAcknowledgement(
    input: {
      workspaceId:  string;
      adminUserId:  string;
      dpaVersion:   string;
    },
    tx: DatabaseClient,
  ): Promise<DpaAcknowledgementRow> {
    const { rows } = await tx.query<DpaAcknowledgementRow>(
      `INSERT INTO dpa_acknowledgements
         (workspace_id, admin_user_id, dpa_version)
       VALUES ($1::uuid, $2::uuid, $3::text)
       RETURNING *`,
      [input.workspaceId, input.adminUserId, input.dpaVersion],
    );
    return rows[0]!;
  }

  /** Returns the most recent DPA acknowledgement for a workspace, if any. */
  async findLatestDpaForWorkspace(
    workspaceId: string,
    client:      DatabaseClient = this.db,
  ): Promise<DpaAcknowledgementRow | null> {
    const { rows } = await client.query<DpaAcknowledgementRow>(
      `SELECT * FROM dpa_acknowledgements
       WHERE workspace_id = $1::uuid
       ORDER BY acknowledged_at DESC
       LIMIT 1`,
      [workspaceId],
    );
    return rows[0] ?? null;
  }
}
