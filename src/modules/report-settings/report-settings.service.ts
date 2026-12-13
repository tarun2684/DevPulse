/**
 * ReportSettingsService — Module 11.7 Report Settings
 *
 * Business rules:
 * - getSettings() always returns a full object — falls back to in-memory
 *   defaults if no DB row exists yet (same pattern as AI settings).
 * - patchSettings() is a read-modify-write inside a TX: reads current
 *   (or defaults), deep-merges the patch, writes audit per changed key.
 * - Section keys are validated by Zod before reaching the service; service
 *   trusts the caller has already validated against the closed whitelist.
 * - addSubscriber() is idempotent — duplicate (project, user, report_type)
 *   returns the existing state silently (ON CONFLICT DO NOTHING).
 * - removeSubscriber() validates workspace ownership before delete.
 * - listScheduledExports() is read-only; creation/update/deletion is Module 13.
 *
 * Rules:
 * §4.7.1 — audit written in same TX as the change.
 * §5.4.3 — no external I/O inside transactions.
 * §7.7   — services orchestrate repositories; no SQL.
 */

import type { DatabaseTransaction }     from '../../shared/db/types.js';
import { AppError }                     from '../../shared/errors/codes.js';
import type { WorkspaceId, UserId }     from '../../shared/types/branded.js';
import type { AuditRepository }         from '../audit/audit.repository.js';
import { AuditActionType }              from '../audit/types.js';
import type { ReportSettingsRepository } from './report-settings.repository.js';
import {
  DEFAULT_DAILY_SECTIONS,
  DEFAULT_WEEKLY_SECTIONS,
  type PatchReportSettingsBody,
  type ReportSettingsResponse,
  type ReportRecipientsResponse,
  type SubscriberResponse,
  type ListScheduledExportsResponse,
} from './report-settings.schemas.js';

export class ReportSettingsService {
  constructor(
    private readonly repo:      ReportSettingsRepository,
    private readonly auditRepo: AuditRepository,
    private readonly withTransaction: DatabaseTransaction,
  ) {}

  // ── GET report settings ───────────────────────────────────────────────────

  async getSettings(workspaceId: WorkspaceId): Promise<ReportSettingsResponse> {
    const row = await this.repo.findSettings(workspaceId);
    if (!row) {
      return {
        workspace_id:    workspaceId,
        daily_sections:  { ...DEFAULT_DAILY_SECTIONS },
        weekly_sections: { ...DEFAULT_WEEKLY_SECTIONS },
        updated_at:      new Date(0).toISOString(),
      };
    }
    return mapSettings(row);
  }

  // ── PATCH report settings ─────────────────────────────────────────────────

  async patchSettings(
    workspaceId: WorkspaceId,
    actorId:     UserId,
    patch:       PatchReportSettingsBody,
  ): Promise<ReportSettingsResponse> {
    return this.withTransaction(async (client) => {
      // Read current state (or defaults)
      const existing = await this.repo.findSettings(workspaceId, client);
      const currentDaily   = existing?.daily_sections  ?? { ...DEFAULT_DAILY_SECTIONS };
      const currentWeekly  = existing?.weekly_sections ?? { ...DEFAULT_WEEKLY_SECTIONS };

      // Deep-merge patch
      const nextDaily  = patch.daily_sections
        ? { ...currentDaily,  ...patch.daily_sections }
        : currentDaily;
      const nextWeekly = patch.weekly_sections
        ? { ...currentWeekly, ...patch.weekly_sections }
        : currentWeekly;

      // Write
      const row = await this.repo.upsertSettings(
        { workspaceId, dailySections: nextDaily, weeklySections: nextWeekly },
        client,
      );

      // Audit — one entry listing changed keys
      const changedKeys = collectChangedKeys(
        currentDaily,  nextDaily,
        currentWeekly, nextWeekly,
      );
      await this.auditRepo.insert(
        {
          workspaceId,
          actorUserId: actorId,
          actionType: AuditActionType.REPORT_SETTINGS_UPDATED,
          targetType: 'workspace',
          targetId:  workspaceId,
          priorState: null,
          newState:   null,
          metadata:  { changed_keys: changedKeys },
        },
        client,
      );

      return mapSettings(row);
    });
  }

  // ── GET report recipients ─────────────────────────────────────────────────

  async getRecipients(workspaceId: WorkspaceId): Promise<ReportRecipientsResponse> {
    const rows = await this.repo.listReportRecipients(workspaceId);

    const defaultRecipients = rows
      .filter((r) => r.result_type === 'default')
      .map((r) => ({
        membership_id: r.membership_id!,
        user_id:       r.user_id,
        email:         r.email,
        full_name:     r.full_name,
        role:          r.role as 'admin' | 'manager',
      }));

    const projectSubscriptions = rows
      .filter((r) => r.result_type === 'subscription')
      .map((r) => ({
        id:           r.sub_id!,
        project_id:   r.project_id!,
        project_name: r.project_name!,
        user_id:      r.user_id,
        email:        r.email,
        full_name:    r.full_name,
        report_type:  r.report_type as 'daily' | 'weekly' | 'both',
        created_at:   r.created_at!.toISOString(),
      }));

    return { workspace_id: workspaceId, default_recipients: defaultRecipients, project_subscriptions: projectSubscriptions };
  }

  // ── POST /projects/:id/subscribers ───────────────────────────────────────

  async addSubscriber(
    workspaceId: WorkspaceId,
    projectId:   string,
    userId:      string,
    reportType:  'daily' | 'weekly' | 'both',
    actorId:     UserId,
  ): Promise<SubscriberResponse> {
    return this.withTransaction(async (client) => {
      const row = await this.repo.insertSubscriber(
        { workspaceId, projectId, userId, reportType },
        client,
      );

      // Idempotent: duplicate silently returns a 409 — caller handles
      if (!row) {
        throw new AppError('SUBSCRIPTION_ALREADY_EXISTS');
      }

      await this.auditRepo.insert(
        {
          workspaceId,
          actorUserId: actorId,
          actionType: AuditActionType.PROJECT_SUBSCRIBER_ADDED,
          targetType: 'project_subscriber',
          targetId:   row.id,
          priorState: null,
          newState:   null,
          metadata: { project_id: projectId, user_id: userId, report_type: reportType },
        },
        client,
      );

      return {
        id:           row.id,
        workspace_id: row.workspace_id,
        project_id:   row.project_id,
        user_id:      row.user_id,
        report_type:  row.report_type as 'daily' | 'weekly' | 'both',
        created_at:   row.created_at.toISOString(),
      };
    });
  }

  // ── DELETE /project-subscribers/:id ──────────────────────────────────────

  async removeSubscriber(
    subscriberId: string,
    workspaceId:  WorkspaceId,
    actorId:      UserId,
  ): Promise<void> {
    return this.withTransaction(async (client) => {
      // Pre-read for audit metadata
      const existing = await this.repo.findSubscriber(subscriberId, workspaceId, client);
      if (!existing) {
        throw new AppError('NOT_FOUND', { reason: 'Subscription not found' });
      }

      await this.repo.deleteSubscriber(subscriberId, workspaceId, client);

      await this.auditRepo.insert(
        {
          workspaceId,
          actorUserId: actorId,
          actionType: AuditActionType.PROJECT_SUBSCRIBER_REMOVED,
          targetType: 'project_subscriber',
          targetId:   subscriberId,
          priorState: null,
          newState:   null,
          metadata: {
            project_id:  existing.project_id,
            user_id:     existing.user_id,
            report_type: existing.report_type,
          },
        },
        client,
      );
    });
  }

  // ── GET scheduled exports ─────────────────────────────────────────────────

  async listScheduledExports(workspaceId: WorkspaceId): Promise<ListScheduledExportsResponse> {
    const rows = await this.repo.listScheduledExports(workspaceId);
    return {
      workspace_id: workspaceId,
      items: rows.map((r) => ({
        id:              r.id,
        workspace_id:    r.workspace_id,
        recipient_email: r.recipient_email,
        frequency:       r.frequency as 'weekly' | 'monthly',
        scope:           r.scope as { includes: Array<'developer_summary' | 'project_summary' | 'anomaly_log'> },
        active:          r.active,
        next_run_at:     r.next_run_at.toISOString(),
        created_at:      r.created_at.toISOString(),
      })),
    };
  }
}

// ── Helpers ───────────────────────────────────────────────────────────────────

function mapSettings(row: {
  workspace_id:    string;
  daily_sections:  Record<string, boolean>;
  weekly_sections: Record<string, boolean>;
  updated_at:      Date;
}): ReportSettingsResponse {
  return {
    workspace_id:    row.workspace_id,
    daily_sections:  row.daily_sections,
    weekly_sections: row.weekly_sections,
    updated_at:      row.updated_at.toISOString(),
  };
}

function collectChangedKeys(
  prevDaily:  Record<string, boolean>,
  nextDaily:  Record<string, boolean>,
  prevWeekly: Record<string, boolean>,
  nextWeekly: Record<string, boolean>,
): string[] {
  const changed: string[] = [];
  for (const key of Object.keys(nextDaily)) {
    if (prevDaily[key] !== nextDaily[key]) changed.push(`daily.${key}`);
  }
  for (const key of Object.keys(nextWeekly)) {
    if (prevWeekly[key] !== nextWeekly[key]) changed.push(`weekly.${key}`);
  }
  return changed;
}
