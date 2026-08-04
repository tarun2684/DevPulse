/**
 * ReportSettingsRepository — Module 11.7 Report Settings
 *
 * Rules:
 * §5.1.1 — all SQL in .sql files.
 * §7.8   — maps SQL rows → domain types; no business logic.
 */

import { readFileSync }        from 'node:fs';
import { fileURLToPath }       from 'node:url';
import { join, dirname }       from 'node:path';
import type { DatabaseClient } from '../../shared/db/types.js';
import type { WorkspaceId }    from '../../shared/types/branded.js';

// ── SQL loader ────────────────────────────────────────────────────────────────

const __dir = dirname(fileURLToPath(import.meta.url));
const sql   = (dir: string, file: string) =>
  readFileSync(join(__dir, '../../../sql', dir, file), 'utf8');

const GET_REPORT_SETTINGS      = sql('report-settings', 'get_report_settings.sql');
const UPSERT_REPORT_SETTINGS   = sql('report-settings', 'upsert_report_settings.sql');
const LIST_REPORT_RECIPIENTS   = sql('report-settings', 'list_report_recipients.sql');
const INSERT_PROJECT_SUBSCRIBER = sql('report-settings', 'insert_project_subscriber.sql');
const FIND_PROJECT_SUBSCRIBER  = sql('report-settings', 'find_project_subscriber.sql');
const DELETE_PROJECT_SUBSCRIBER = sql('report-settings', 'delete_project_subscriber.sql');
const LIST_SCHEDULED_EXPORTS   = sql('scheduled-exports', 'list_scheduled_exports.sql');

// ── Row types ─────────────────────────────────────────────────────────────────

export interface ReportSettingsRow {
  workspace_id:    string;
  daily_sections:  Record<string, boolean>;
  weekly_sections: Record<string, boolean>;
  updated_at:      Date;
}

export interface RecipientQueryRow {
  result_type:   'default' | 'subscription';
  sub_id:        string | null;
  project_id:    string | null;
  project_name:  string | null;
  membership_id: string | null;
  user_id:       string;
  email:         string;
  full_name:     string;
  role:          string | null;
  report_type:   string | null;
  created_at:    Date | null;
}

export interface ProjectSubscriberRow {
  id:            string;
  workspace_id:  string;
  project_id:    string;
  project_name?: string;
  user_id:       string;
  email?:        string;
  report_type:   string;
  created_at:    Date;
}

/** Read-only projection used by Module 11.7 settings surface. */
export interface ScheduledExportRow {
  id:                 string;
  workspace_id:       string;
  created_by_user_id: string | null;
  kind:               string;
  recipient_email:    string;
  frequency:          string;
  scope:              Record<string, unknown>;
  active:             boolean;
  next_run_at:        Date;
  last_run_at:        Date | null;
  last_run_status:    string | null;
  created_at:         Date;
  updated_at:         Date;
}

// ── Repository ────────────────────────────────────────────────────────────────

export class ReportSettingsRepository {
  constructor(private readonly db: DatabaseClient) {}

  async findSettings(
    workspaceId: WorkspaceId,
    client: DatabaseClient = this.db,
  ): Promise<ReportSettingsRow | null> {
    const { rows } = await client.query<ReportSettingsRow>(
      GET_REPORT_SETTINGS,
      [workspaceId],
    );
    return rows[0] ?? null;
  }

  async upsertSettings(
    input: {
      workspaceId:    WorkspaceId;
      dailySections:  Record<string, boolean>;
      weeklySections: Record<string, boolean>;
    },
    client: DatabaseClient,
  ): Promise<ReportSettingsRow> {
    const { rows } = await client.query<ReportSettingsRow>(
      UPSERT_REPORT_SETTINGS,
      [
        input.workspaceId,
        JSON.stringify(input.dailySections),
        JSON.stringify(input.weeklySections),
      ],
    );
    const row = rows[0];
    if (!row) throw new Error('upsert_report_settings returned no rows');
    return row;
  }

  async listReportRecipients(
    workspaceId: WorkspaceId,
    client: DatabaseClient = this.db,
  ): Promise<RecipientQueryRow[]> {
    const { rows } = await client.query<RecipientQueryRow>(
      LIST_REPORT_RECIPIENTS,
      [workspaceId],
    );
    return rows;
  }

  /**
   * Returns null when a duplicate already exists (ON CONFLICT DO NOTHING).
   */
  async insertSubscriber(
    input: {
      workspaceId: WorkspaceId;
      projectId:   string;
      userId:      string;
      reportType:  string;
    },
    client: DatabaseClient,
  ): Promise<ProjectSubscriberRow | null> {
    const { rows } = await client.query<ProjectSubscriberRow>(
      INSERT_PROJECT_SUBSCRIBER,
      [input.workspaceId, input.projectId, input.userId, input.reportType],
    );
    return rows[0] ?? null;
  }

  async findSubscriber(
    subscriberId: string,
    workspaceId:  WorkspaceId,
    client: DatabaseClient = this.db,
  ): Promise<ProjectSubscriberRow | null> {
    const { rows } = await client.query<ProjectSubscriberRow>(
      FIND_PROJECT_SUBSCRIBER,
      [subscriberId, workspaceId],
    );
    return rows[0] ?? null;
  }

  /**
   * Returns the deleted row, or null if not found / wrong workspace.
   */
  async deleteSubscriber(
    subscriberId: string,
    workspaceId:  WorkspaceId,
    client: DatabaseClient,
  ): Promise<ProjectSubscriberRow | null> {
    const { rows } = await client.query<ProjectSubscriberRow>(
      DELETE_PROJECT_SUBSCRIBER,
      [subscriberId, workspaceId],
    );
    return rows[0] ?? null;
  }

  async listScheduledExports(
    workspaceId: WorkspaceId,
    client: DatabaseClient = this.db,
  ): Promise<ScheduledExportRow[]> {
    const { rows } = await client.query<ScheduledExportRow>(
      LIST_SCHEDULED_EXPORTS,
      [workspaceId],
    );
    return rows;
  }
}
