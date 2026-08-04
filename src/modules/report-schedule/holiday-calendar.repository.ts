/**
 * HolidayCalendarRepository — reads and writes the holiday_calendar table.
 */

import type { DatabaseClient } from '../../shared/db/types.js';
import type { WorkspaceId, UserId } from '../../shared/types/branded.js';

export type HolidayId = string & { readonly __brand: 'HolidayId' };

export interface HolidayRow {
  id:           HolidayId;
  workspace_id: WorkspaceId;
  date:         string;   // ISO date string from Postgres DATE column
  reason:       string | null;
  created_by:   UserId;
  created_at:   Date;
}

export class HolidayCalendarRepository {
  constructor(private readonly db: DatabaseClient) {}

  async insert(
    input: { workspaceId: WorkspaceId; date: string; reason: string | null; createdBy: UserId },
    tx:    DatabaseClient,
  ): Promise<HolidayRow> {
    const { rows } = await tx.query<HolidayRow>(
      `INSERT INTO holiday_calendar (workspace_id, date, reason, created_by)
       VALUES ($1::uuid, $2::date, $3::text, $4::uuid)
       RETURNING id, workspace_id, date::text, reason, created_by, created_at`,
      [input.workspaceId, input.date, input.reason, input.createdBy],
    );
    const row = rows[0];
    if (!row) throw new Error('insert_holiday returned no rows');
    return row;
  }

  async findById(id: HolidayId, workspaceId: WorkspaceId, client: DatabaseClient = this.db): Promise<HolidayRow | null> {
    const { rows } = await client.query<HolidayRow>(
      `SELECT id, workspace_id, date::text, reason, created_by, created_at
       FROM holiday_calendar WHERE id = $1::uuid AND workspace_id = $2::uuid`,
      [id, workspaceId],
    );
    return rows[0] ?? null;
  }

  async listForWorkspace(
    workspaceId: WorkspaceId,
    yearFilter:  number | null,
    monthFilter: number | null,
    client:      DatabaseClient = this.db,
  ): Promise<HolidayRow[]> {
    const { rows } = await client.query<HolidayRow>(
      `SELECT id, workspace_id, date::text, reason, created_by, created_at
       FROM holiday_calendar
       WHERE workspace_id = $1::uuid
         AND ($2::integer IS NULL OR EXTRACT(YEAR  FROM date) = $2::integer)
         AND ($3::integer IS NULL OR EXTRACT(MONTH FROM date) = $3::integer)
       ORDER BY date ASC`,
      [workspaceId, yearFilter, monthFilter],
    );
    return rows;
  }

  /** Returns just the ISO date strings for schedule computations. */
  async listDatesForWorkspace(workspaceId: WorkspaceId, client: DatabaseClient = this.db): Promise<string[]> {
    const { rows } = await client.query<{ date: string }>(
      `SELECT date::text AS date FROM holiday_calendar WHERE workspace_id = $1::uuid ORDER BY date ASC`,
      [workspaceId],
    );
    return rows.map(r => r.date);
  }

  async countForWorkspace(workspaceId: WorkspaceId, client: DatabaseClient = this.db): Promise<number> {
    const { rows } = await client.query<{ cnt: number }>(
      `SELECT COUNT(*)::integer AS cnt FROM holiday_calendar WHERE workspace_id = $1::uuid`,
      [workspaceId],
    );
    return rows[0]?.cnt ?? 0;
  }

  async delete(id: HolidayId, workspaceId: WorkspaceId, tx: DatabaseClient): Promise<HolidayRow | null> {
    const { rows } = await tx.query<HolidayRow>(
      `DELETE FROM holiday_calendar WHERE id = $1::uuid AND workspace_id = $2::uuid
       RETURNING id, workspace_id, date::text, reason, created_by, created_at`,
      [id, workspaceId],
    );
    return rows[0] ?? null;
  }
}
