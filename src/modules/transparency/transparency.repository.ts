/**
 * transparency.repository.ts — Module 9.3 Transparency Mode data access layer.
 *
 * Raw SQL only, no ORM (Rules §5.1).
 * This repository is the sole module allowed to read flag_notes and
 * developer_item_status.  All queries assert membership ownership so
 * no developer can ever read another developer's transparency data.
 */

import type { DatabaseClient, DatabaseTransaction } from '../../shared/db/types.js';
import type { WorkspaceId, MembershipId }           from '../../shared/types/branded.js';

// ---------------------------------------------------------------------------
// Row types
// ---------------------------------------------------------------------------

export interface CcsRow {
  score_date:           string;
  score:                number;
  consistency:          number;
  depth:                number;
  message_quality:      number;
  review_participation: number;
  spread:               number;
  weights_used:         Record<string, number>;
  trend_7d:             number | null;
  trend_30d:            number | null;
  computed_at:          Date;
}

export interface InsightRow {
  id:                  string;
  type:                string;
  severity:            string;
  body:                string;
  confidence:          string;
  source_data_ref:     Record<string, unknown>;
  prompt_key:          string | null;
  prompt_version:      number | null;
  created_at:          Date;
  developer_status:    string | null;
  note_id:             string | null;
  note_body:           string | null;
  note_shared:         boolean | null;
  note_created_at:     Date | null;
  note_updated_at:     Date | null;
}

export interface AnomalyRow {
  id:               string;
  type:             string;
  severity:         string;
  detail:           Record<string, unknown>;
  detected_at:      Date;
  developer_status: string | null;
  note_id:          string | null;
  note_body:        string | null;
  note_shared:      boolean | null;
  note_created_at:  Date | null;
  note_updated_at:  Date | null;
}

export interface FlagNoteRow {
  id:                  string;
  membership_id:       string;
  insight_id:          string | null;
  anomaly_id:          string | null;
  body:                string;
  shared_with_manager: boolean;
  deleted_at:          Date | null;
  created_at:          Date;
  updated_at:          Date;
}

// ---------------------------------------------------------------------------
// Repository
// ---------------------------------------------------------------------------

export class TransparencyRepository {
  constructor(private readonly db: DatabaseClient) {}

  /**
   * Returns the most recent CCS row for the membership, or null when no score
   * has been computed yet (developer has < 3 active days of data).
   */
  async getLatestCcs(
    membershipId: MembershipId,
    workspaceId:  WorkspaceId,
  ): Promise<CcsRow | null> {
    const { rows } = await this.db.query<CcsRow>(
      `SELECT
         date::text         AS score_date,
         score,
         consistency,
         depth,
         message_quality,
         review_participation,
         spread,
         weights_used,
         trend_7d,
         trend_30d,
         computed_at
       FROM   commit_context_scores
       WHERE  membership_id = $1::uuid
         AND  workspace_id  = $2::uuid
       ORDER  BY date DESC
       LIMIT  1`,
      [membershipId, workspaceId],
    );
    return rows[0] ?? null;
  }

  /**
   * Returns AI insights targeting this developer (subject_type='developer'),
   * joined to their developer_item_status and any flag note they have written.
   */
  async getDeveloperInsights(
    workspaceId:  WorkspaceId,
    membershipId: MembershipId,
    limit:        number,
    offset:       number,
  ): Promise<InsightRow[]> {
    const { rows } = await this.db.query<InsightRow>(
      `SELECT
         i.id,
         i.type,
         i.severity,
         i.body,
         i.confidence,
         i.source_data_ref,
         i.prompt_key,
         i.prompt_version,
         i.created_at,
         dis.status          AS developer_status,
         fn.id               AS note_id,
         fn.body             AS note_body,
         fn.shared_with_manager AS note_shared,
         fn.created_at       AS note_created_at,
         fn.updated_at       AS note_updated_at
       FROM   insights i
       LEFT   JOIN developer_item_status dis
                ON dis.membership_id = $2::uuid
               AND dis.item_type     = 'insight'
               AND dis.item_id       = i.id
       LEFT   JOIN flag_notes fn
                ON fn.membership_id = $2::uuid
               AND fn.insight_id    = i.id
               AND fn.deleted_at    IS NULL
       WHERE  i.workspace_id = $1::uuid
         AND  i.subject_type = 'developer'
         AND  i.subject_id   = $2::uuid
       ORDER  BY i.created_at DESC
       LIMIT  $3
       OFFSET $4`,
      [workspaceId, membershipId, limit, offset],
    );
    return rows;
  }

  /**
   * Returns anomalies targeting this developer (subject_type='developer'),
   * joined to their developer_item_status and any flag note they have written.
   */
  async getDeveloperAnomalies(
    workspaceId:  WorkspaceId,
    membershipId: MembershipId,
    limit:        number,
    offset:       number,
  ): Promise<AnomalyRow[]> {
    const { rows } = await this.db.query<AnomalyRow>(
      `SELECT
         a.id,
         a.type,
         a.severity,
         a.detail,
         a.detected_at,
         dis.status          AS developer_status,
         fn.id               AS note_id,
         fn.body             AS note_body,
         fn.shared_with_manager AS note_shared,
         fn.created_at       AS note_created_at,
         fn.updated_at       AS note_updated_at
       FROM   anomalies a
       LEFT   JOIN developer_item_status dis
                ON dis.membership_id = $2::uuid
               AND dis.item_type     = 'anomaly'
               AND dis.item_id       = a.id
       LEFT   JOIN flag_notes fn
                ON fn.membership_id = $2::uuid
               AND fn.anomaly_id    = a.id
               AND fn.deleted_at    IS NULL
       WHERE  a.workspace_id = $1::uuid
         AND  a.subject_type = 'developer'
         AND  a.subject_id   = $2::uuid
       ORDER  BY a.detected_at DESC
       LIMIT  $3
       OFFSET $4`,
      [workspaceId, membershipId, limit, offset],
    );
    return rows;
  }

  /**
   * Verifies that an insight exists and belongs to this developer in this
   * workspace.  Returns true if valid.
   */
  async insightBelongsToMember(
    insightId:    string,
    membershipId: MembershipId,
    workspaceId:  WorkspaceId,
  ): Promise<boolean> {
    const { rows } = await this.db.query<{ exists: boolean }>(
      `SELECT EXISTS(
         SELECT 1 FROM insights
         WHERE  id           = $1::uuid
           AND  workspace_id = $2::uuid
           AND  subject_type = 'developer'
           AND  subject_id   = $3::uuid
       ) AS exists`,
      [insightId, workspaceId, membershipId],
    );
    return rows[0]?.exists ?? false;
  }

  /**
   * Verifies that an anomaly exists and targets this developer in this
   * workspace.  Returns true if valid.
   */
  async anomalyBelongsToMember(
    anomalyId:    string,
    membershipId: MembershipId,
    workspaceId:  WorkspaceId,
  ): Promise<boolean> {
    const { rows } = await this.db.query<{ exists: boolean }>(
      `SELECT EXISTS(
         SELECT 1 FROM anomalies
         WHERE  id           = $1::uuid
           AND  workspace_id = $2::uuid
           AND  subject_type = 'developer'
           AND  subject_id   = $3::uuid
       ) AS exists`,
      [anomalyId, workspaceId, membershipId],
    );
    return rows[0]?.exists ?? false;
  }

  /**
   * Inserts a new flag note. Returns the created row.
   */
  async insertFlagNote(
    input: {
      membershipId: MembershipId;
      insightId:    string | null;
      anomalyId:    string | null;
      body:         string;
    },
    client: DatabaseClient | DatabaseTransaction = this.db,
  ): Promise<FlagNoteRow> {
    const { rows } = await client.query<FlagNoteRow>(
      `INSERT INTO flag_notes (membership_id, insight_id, anomaly_id, body)
       VALUES ($1::uuid, $2::uuid, $3::uuid, $4::text)
       RETURNING
         id, membership_id, insight_id, anomaly_id, body,
         shared_with_manager, deleted_at, created_at, updated_at`,
      [
        input.membershipId,
        input.insightId   ?? null,
        input.anomalyId   ?? null,
        input.body,
      ],
    );
    return rows[0]!;
  }

  /**
   * Fetches a single non-deleted flag note, asserting membership ownership.
   * Returns null when not found or already deleted.
   */
  async findFlagNoteById(
    noteId:       string,
    membershipId: MembershipId,
  ): Promise<FlagNoteRow | null> {
    const { rows } = await this.db.query<FlagNoteRow>(
      `SELECT
         id, membership_id, insight_id, anomaly_id, body,
         shared_with_manager, deleted_at, created_at, updated_at
       FROM   flag_notes
       WHERE  id            = $1::uuid
         AND  membership_id = $2::uuid
         AND  deleted_at    IS NULL`,
      [noteId, membershipId],
    );
    return rows[0] ?? null;
  }

  /**
   * Updates body and/or shared_with_manager (COALESCE — null means keep existing).
   * Returns the updated row or null when not found / already deleted.
   */
  async updateFlagNote(
    noteId:             string,
    membershipId:       MembershipId,
    body:               string | null,
    sharedWithManager:  boolean | null,
    client:             DatabaseClient | DatabaseTransaction = this.db,
  ): Promise<FlagNoteRow | null> {
    const { rows } = await client.query<FlagNoteRow>(
      `UPDATE flag_notes
       SET
         body                = COALESCE($3::text,    body),
         shared_with_manager = COALESCE($4::boolean, shared_with_manager),
         updated_at          = now()
       WHERE  id            = $1::uuid
         AND  membership_id = $2::uuid
         AND  deleted_at    IS NULL
       RETURNING
         id, membership_id, insight_id, anomaly_id, body,
         shared_with_manager, deleted_at, created_at, updated_at`,
      [noteId, membershipId, body ?? null, sharedWithManager ?? null],
    );
    return rows[0] ?? null;
  }

  /**
   * Soft-deletes a flag note. Returns { id, deleted_at } or null when not found.
   */
  async softDeleteFlagNote(
    noteId:       string,
    membershipId: MembershipId,
    client:       DatabaseClient | DatabaseTransaction = this.db,
  ): Promise<{ id: string; deleted_at: Date } | null> {
    const { rows } = await client.query<{ id: string; deleted_at: Date }>(
      `UPDATE flag_notes
       SET deleted_at = now(), updated_at = now()
       WHERE  id            = $1::uuid
         AND  membership_id = $2::uuid
         AND  deleted_at    IS NULL
       RETURNING id, deleted_at`,
      [noteId, membershipId],
    );
    return rows[0] ?? null;
  }

  /**
   * Resolves membership_id for a user in a workspace.
   */
  async findMembershipId(
    userId:      string,
    workspaceId: WorkspaceId,
  ): Promise<MembershipId | null> {
    const { rows } = await this.db.query<{ id: string }>(
      `SELECT m.id
       FROM   memberships m
       WHERE  m.user_id      = $1::uuid
         AND  m.workspace_id = $2::uuid
         AND  m.status       = 'active'
         AND  m.deleted_at   IS NULL
       LIMIT 1`,
      [userId, workspaceId],
    );
    return (rows[0]?.id as MembershipId) ?? null;
  }

  /**
   * Returns shared notes for a membership — used by Module 5.2 manager digest.
   */
  async getSharedNotes(membershipId: MembershipId): Promise<FlagNoteRow[]> {
    const { rows } = await this.db.query<FlagNoteRow>(
      `SELECT
         id, membership_id, insight_id, anomaly_id, body,
         shared_with_manager, deleted_at, created_at, updated_at
       FROM   flag_notes
       WHERE  membership_id       = $1::uuid
         AND  shared_with_manager = TRUE
         AND  deleted_at          IS NULL
       ORDER  BY updated_at DESC`,
      [membershipId],
    );
    return rows;
  }
}
