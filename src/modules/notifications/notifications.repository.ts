/**
 * notifications.repository.ts — Full Module 10 data-access layer.
 *
 * Extends the minimal §8.5 stub (which provided getPreference + insertDelivered)
 * with the complete set of SQL operations needed by the full notifications
 * service, controller, and workers.
 *
 * Rules §5.1 — all SQL in .sql files; no inline SQL strings.
 * Rules §4.3 — payload is always post-consent-projection before it reaches here.
 */

import type { DatabaseClient } from '../../shared/db/types.js';
import {
  toMembershipId,
  toUserId,
  type MembershipId,
  type Role,
  type WorkspaceId,
  type UserId,
} from '../../shared/types/branded.js';
import type { NotificationType } from './types.js';

// ── Row types ─────────────────────────────────────────────────────────────────

export type NotificationChannel = 'email' | 'in_app' | 'push';

export interface NotificationPreferenceRow {
  user_id:            UserId;
  notification_type:  string;
  email_enabled:      boolean;
  in_app_enabled:     boolean;
  push_enabled:       boolean;
  frequency:          'immediate' | 'batched';
  quiet_hours_start:  string | null; // 'HH:MM:SS'
  quiet_hours_end:    string | null;
  /** IANA timezone name for quiet-hours evaluation. NULL = inherit workspace timezone. */
  timezone:           string | null;
  created_at:         Date;
  updated_at:         Date;
}

export interface NotificationRow {
  id:                 string;
  workspace_id:       WorkspaceId;
  user_id:            UserId;
  type:               string;
  channel:            NotificationChannel;
  payload:            Record<string, unknown>;
  source_anomaly_id:  string | null;
  source_kudos_id:    string | null;
  source_report_id:   string | null;
  source_insight_id:  string | null;
  expires_at:         Date | null;
  read:               boolean;
  read_at:            Date | null;
  delivered_at:       Date | null;
  created_at:         Date;
}

export interface PushTokenRow {
  id:           string;
  user_id:      UserId;
  platform:     'fcm_android' | 'apns_ios' | 'fcm_ios';
  token:        string;
  device_label: string | null;
  created_at:   Date;
  last_used_at: Date | null;
  revoked_at:   Date | null;
}

export type NotificationDeliveryStatus = 'pending' | 'sent' | 'delivered' | 'failed' | 'bounced';

export interface NotificationDeliveryRow {
  id:              string;
  notification_id: string;
  channel:         NotificationChannel;
  status:          NotificationDeliveryStatus;
  attempted_at:    Date;
  delivered_at:    Date | null;
  error:           string | null;
}

export interface BatchedOutboxRow {
  id:                string;
  user_id:           UserId;
  workspace_id:      WorkspaceId;
  notification_type: string;
  payload:           Record<string, unknown>;
  enqueued_at:       Date;
  flushed_at:        Date | null;
  /** UUID shared by all rows flushed in the same batch pass. NULL = not yet flushed. */
  batch_id:          string | null;
}

// ── Default preference (applied when no row exists for a (user, type) pair) ──

/** PRD §10.1 defaults: deliver via all default channels, no quiet hours. */
export const DEFAULT_NOTIFICATION_PREFERENCE: Omit<
  NotificationPreferenceRow,
  'user_id' | 'notification_type' | 'created_at' | 'updated_at'
> = {
  email_enabled:     true,
  in_app_enabled:    true,
  push_enabled:      false,
  frequency:         'immediate',
  quiet_hours_start: null,
  quiet_hours_end:   null,
  timezone:          null,
};

// ── Insert input ──────────────────────────────────────────────────────────────

export interface InsertNotificationInput {
  workspaceId:       WorkspaceId;
  userId:             UserId;
  type:               string;
  channel:            NotificationChannel;
  payload:            Record<string, unknown>;
  sourceAnomalyId?:   string;
  sourceKudosId?:     string;
  sourceReportId?:    string;
  sourceInsightId?:   string;
  expiresAt?:         Date;
}

// ── Repository ────────────────────────────────────────────────────────────────

export class NotificationsRepository {
  constructor(private readonly db: DatabaseClient) {}

  async listUsersByIds(
    workspaceId: WorkspaceId,
    userIds: readonly UserId[],
  ): Promise<Array<{ userId: UserId; email: string }>> {
    if (userIds.length === 0) return [];

    const { rows } = await this.db.query<{ user_id: string; email: string }>(
      `SELECT DISTINCT m.user_id, u.email
       FROM memberships m
       JOIN users u ON u.id = m.user_id
       WHERE m.workspace_id = $1::uuid
         AND m.user_id = ANY($2::uuid[])
         AND m.status = 'active'
       ORDER BY m.user_id`,
      [workspaceId, userIds],
    );

    return rows.map(row => ({ userId: toUserId(row.user_id), email: row.email }));
  }

  async listUsersByRoles(
    workspaceId: WorkspaceId,
    roles: readonly Role[],
  ): Promise<Array<{ userId: UserId; email: string; membershipId: MembershipId }>> {
    if (roles.length === 0) return [];

    const { rows } = await this.db.query<{
      user_id: string;
      membership_id: string;
      email: string;
    }>(
      `SELECT m.user_id, m.id AS membership_id, u.email
       FROM memberships m
       JOIN users u ON u.id = m.user_id
       WHERE m.workspace_id = $1::uuid
         AND m.status = 'active'
         AND m.role = ANY($2::text[])
       ORDER BY u.full_name, m.id`,
      [workspaceId, roles],
    );

    return rows.map(row => ({
      userId: toUserId(row.user_id),
      email: row.email,
      membershipId: toMembershipId(row.membership_id),
    }));
  }

  async findUserByMembership(
    membershipId: MembershipId,
  ): Promise<{ userId: UserId; email: string; membershipId: MembershipId } | null> {
    const { rows } = await this.db.query<{
      user_id: string;
      membership_id: string;
      email: string;
    }>(
      `SELECT m.user_id, m.id AS membership_id, u.email
       FROM memberships m
       JOIN users u ON u.id = m.user_id
       WHERE m.id = $1::uuid
         AND m.status = 'active'`,
      [membershipId],
    );
    const row = rows[0];
    return row
      ? {
          userId: toUserId(row.user_id),
          email: row.email,
          membershipId: toMembershipId(row.membership_id),
        }
      : null;
  }

  async listReportRecipients(
    workspaceId: WorkspaceId,
    projectId: string,
  ): Promise<Array<{ userId: UserId; email: string; membershipId: MembershipId }>> {
    const { rows } = await this.db.query<{
      user_id: string;
      membership_id: string;
      email: string;
    }>(
      `SELECT DISTINCT m.user_id, m.id AS membership_id, u.email
       FROM project_report_subscriptions prs
       JOIN memberships m
         ON m.user_id = prs.user_id
        AND m.workspace_id = prs.workspace_id
       JOIN users u ON u.id = m.user_id
       WHERE prs.workspace_id = $1::uuid
         AND prs.project_id = $2::uuid
         AND m.status = 'active'
       ORDER BY m.user_id, m.id`,
      [workspaceId, projectId],
    );

    return rows.map(row => ({
      userId: toUserId(row.user_id),
      email: row.email,
      membershipId: toMembershipId(row.membership_id),
    }));
  }

  // ── Preferences ────────────────────────────────────────────────────────────

  /**
   * Load a single (user, type) preference row.
   * Returns null when no explicit preference exists — service must apply registry defaults.
   *
   * @example
   * const pref = await repo.getPreference(userId, 'critical_anomaly');
   */
  async getPreference(
    userId: UserId,
    notificationType: string,
    client: DatabaseClient = this.db,
  ): Promise<NotificationPreferenceRow | null> {
    const { rows } = await client.query<NotificationPreferenceRow>(
      `SELECT user_id, notification_type, email_enabled, in_app_enabled,
              push_enabled, frequency,
              quiet_hours_start::text AS quiet_hours_start,
              quiet_hours_end::text   AS quiet_hours_end,
              timezone,
              created_at, updated_at
       FROM notification_preferences
       WHERE user_id = $1::uuid AND notification_type = $2::text`,
      [userId, notificationType],
    );
    return rows[0] ?? null;
  }

  /**
   * Load all preference rows for a user (for the GET /preferences endpoint).
   *
   * @example
   * const prefs = await repo.getAllPreferences(userId);
   */
  async getAllPreferences(
    userId: UserId,
    client: DatabaseClient = this.db,
  ): Promise<NotificationPreferenceRow[]> {
    const { rows } = await client.query<NotificationPreferenceRow>(
      `SELECT user_id, notification_type, email_enabled, in_app_enabled,
              push_enabled, frequency,
              quiet_hours_start::text AS quiet_hours_start,
              quiet_hours_end::text   AS quiet_hours_end,
              timezone,
              created_at, updated_at
       FROM notification_preferences
       WHERE user_id = $1::uuid
       ORDER BY notification_type`,
      [userId],
    );
    return rows;
  }

  /**
   * Upsert a preference row (PATCH creates or replaces).
   *
   * @example
   * await repo.upsertPreference({
   *   userId, notificationType: 'pr_stale',
   *   emailEnabled: true, inAppEnabled: true, pushEnabled: false,
   *   frequency: 'immediate', quietHoursStart: '22:00', quietHoursEnd: '07:00',
   *   timezone: 'America/New_York',
   * });
   */
  async upsertPreference(
    input: {
      userId:             UserId;
      notificationType:   string;
      emailEnabled:       boolean;
      inAppEnabled:       boolean;
      pushEnabled:        boolean;
      frequency:          'immediate' | 'batched';
      quietHoursStart:    string | null;
      quietHoursEnd:      string | null;
      timezone:           string | null;
    },
    client: DatabaseClient = this.db,
  ): Promise<NotificationPreferenceRow> {
    const { rows } = await client.query<NotificationPreferenceRow>(
      `INSERT INTO notification_preferences (
         user_id, notification_type, email_enabled, in_app_enabled,
         push_enabled, frequency, quiet_hours_start, quiet_hours_end, timezone
       )
       VALUES ($1::uuid, $2::text, $3::boolean, $4::boolean, $5::boolean, $6::text,
               $7::time, $8::time, $9::text)
       ON CONFLICT (user_id, notification_type)
       DO UPDATE SET
         email_enabled     = EXCLUDED.email_enabled,
         in_app_enabled    = EXCLUDED.in_app_enabled,
         push_enabled      = EXCLUDED.push_enabled,
         frequency         = EXCLUDED.frequency,
         quiet_hours_start = EXCLUDED.quiet_hours_start,
         quiet_hours_end   = EXCLUDED.quiet_hours_end,
         timezone          = EXCLUDED.timezone,
         updated_at        = now()
       RETURNING
         user_id, notification_type, email_enabled, in_app_enabled,
         push_enabled, frequency,
         quiet_hours_start::text AS quiet_hours_start,
         quiet_hours_end::text   AS quiet_hours_end,
         timezone,
         created_at, updated_at`,
      [
        input.userId,
        input.notificationType,
        input.emailEnabled,
        input.inAppEnabled,
        input.pushEnabled,
        input.frequency,
        input.quietHoursStart ?? null,
        input.quietHoursEnd   ?? null,
        input.timezone        ?? null,
      ],
    );
    const row = rows[0];
    if (!row) throw new Error('notification_preferences upsert returned no row — invariant violation');
    return row;
  }

  // ── Notifications ──────────────────────────────────────────────────────────

  /**
   * Insert one (user, channel) delivery row and mark it delivered immediately.
   * For queued/push deliveries the delivered_at is set at actual delivery time,
   * but for synchronous email/in-app fan-out we mark now().
   *
   * @example
   * await repo.insertDelivered({
   *   workspaceId, userId, type: 'critical_anomaly', channel: 'email',
   *   payload: { anomaly_type: 'force_push', severity: 'critical', subject_label: 'Priya Shah' },
   *   sourceAnomalyId: anomaly.id,
   * });
   */
  async insertDelivered(
    input: InsertNotificationInput,
    client: DatabaseClient = this.db,
  ): Promise<NotificationRow> {
    const { rows } = await client.query<NotificationRow>(
      `INSERT INTO notifications (
         workspace_id, user_id, type, channel, payload,
         source_anomaly_id, source_kudos_id, source_report_id, source_insight_id,
         expires_at, delivered_at
       )
       VALUES (
         $1::uuid, $2::uuid, $3::text, $4::text, $5::jsonb,
         $6::uuid, $7::uuid, $8::uuid, $9::uuid,
         $10::timestamptz, now()
       )
       RETURNING
         id, workspace_id, user_id, type, channel, payload,
         source_anomaly_id::text  AS source_anomaly_id,
         source_kudos_id::text    AS source_kudos_id,
         source_report_id::text   AS source_report_id,
         source_insight_id::text  AS source_insight_id,
         expires_at, read, delivered_at, created_at`,
      [
        input.workspaceId,
        input.userId,
        input.type,
        input.channel,
        JSON.stringify(input.payload),
        input.sourceAnomalyId  ?? null,
        input.sourceKudosId    ?? null,
        input.sourceReportId   ?? null,
        input.sourceInsightId  ?? null,
        input.expiresAt        ?? null,
      ],
    );
    const row = rows[0];
    if (!row) throw new Error('notifications insert returned no row — invariant violation');
    return row;
  }

  /**
   * Paginated list of notifications for one (user, workspace) pair.
   * Cursor = { createdAt, id } for stable pagination (Rules §8.1.4).
   *
   * @example
   * const rows = await repo.listNotifications({
   *   userId, workspaceId,
   *   typeFilter: 'critical_anomaly', readFilter: false,
   *   cursor: null, limit: 25,
   * });
   */
  async listNotifications(input: {
    userId:       UserId;
    workspaceId:  WorkspaceId;
    typeFilter?:  string;
    readFilter?:  boolean;
    cursor?:      { createdAt: Date; id: string } | null;
    limit:        number;
  }, client: DatabaseClient = this.db): Promise<NotificationRow[]> {
    const { rows } = await client.query<NotificationRow>(
      `SELECT
         id, workspace_id, user_id, type, channel, payload,
         source_anomaly_id::text  AS source_anomaly_id,
         source_kudos_id::text    AS source_kudos_id,
         source_report_id::text   AS source_report_id,
         source_insight_id::text  AS source_insight_id,
         expires_at, read, delivered_at, created_at
       FROM notifications
       WHERE user_id      = $1::uuid
         AND workspace_id = $2::uuid
         AND ($3::text    IS NULL OR type = $3::text)
         AND ($4::boolean IS NULL OR read = $4::boolean)
         AND (
           $5::timestamptz IS NULL
           OR created_at < $5::timestamptz
           OR (created_at = $5::timestamptz AND id < $6::uuid)
         )
       ORDER BY created_at DESC, id DESC
       LIMIT $7::int`,
      [
        input.userId,
        input.workspaceId,
        input.typeFilter  ?? null,
        input.readFilter  ?? null,
        input.cursor?.createdAt ?? null,
        input.cursor?.id        ?? null,
        input.limit,
      ],
    );
    return rows;
  }

  /**
   * Mark one notification as read, scoped to the owning user.
   * Returns null when not found or ownership mismatch.
   *
   * @example
   * const updated = await repo.markRead(notificationId, userId, workspaceId);
   */
  async markRead(
    notificationId: string,
    userId:          UserId,
    workspaceId:     WorkspaceId,
    client:          DatabaseClient = this.db,
  ): Promise<NotificationRow | null> {
    const { rows } = await client.query<NotificationRow>(
      `UPDATE notifications
       SET    read = TRUE
       WHERE  id           = $1::uuid
         AND  user_id      = $2::uuid
         AND  workspace_id = $3::uuid
       RETURNING
         id, workspace_id, user_id, type, channel, payload,
         source_anomaly_id::text  AS source_anomaly_id,
         source_kudos_id::text    AS source_kudos_id,
         source_report_id::text   AS source_report_id,
         source_insight_id::text  AS source_insight_id,
         expires_at, read, delivered_at, created_at`,
      [notificationId, userId, workspaceId],
    );
    return rows[0] ?? null;
  }

  /**
   * Mark all unread notifications as read for a (user, workspace) pair.
   * Returns the count of rows updated.
   *
   * @example
   * const { count } = await repo.markAllRead(userId, workspaceId);
   */
  async markAllRead(
    userId:      UserId,
    workspaceId: WorkspaceId,
    client:      DatabaseClient = this.db,
  ): Promise<{ count: number }> {
    const { rowCount } = await client.query(
      `UPDATE notifications
       SET    read = TRUE
       WHERE  user_id      = $1::uuid
         AND  workspace_id = $2::uuid
         AND  read         = FALSE`,
      [userId, workspaceId],
    );
    return { count: rowCount ?? 0 };
  }

  // ── Push tokens ────────────────────────────────────────────────────────────

  /**
   * Register a mobile push token (upsert on user_id + token).
   *
   * @example
   * await repo.upsertPushToken({ userId, platform: 'fcm_android', token: '...', deviceLabel: 'Pixel 8' });
   */
  async upsertPushToken(
    input: { userId: UserId; platform: string; token: string; deviceLabel: string | null },
    client: DatabaseClient = this.db,
  ): Promise<PushTokenRow> {
    const { rows } = await client.query<PushTokenRow>(
      `INSERT INTO push_tokens (user_id, platform, token, device_label, last_used_at)
       VALUES ($1::uuid, $2::text, $3::text, $4::text, now())
       ON CONFLICT (user_id, token)
       DO UPDATE SET
         platform     = EXCLUDED.platform,
         device_label = EXCLUDED.device_label,
         last_used_at = now()
       RETURNING id, user_id, platform, token, device_label, created_at, last_used_at`,
      [input.userId, input.platform, input.token, input.deviceLabel],
    );
    const row = rows[0];
    if (!row) throw new Error('push_tokens upsert returned no row — invariant violation');
    return row;
  }

  /**
   * Delete one push token, scoped to the owning user.
   * Returns the deleted row or null when not found / ownership mismatch.
   *
   * @example
   * const deleted = await repo.deletePushToken(tokenId, userId);
   */
  async deletePushToken(
    tokenId: string,
    userId:  UserId,
    client:  DatabaseClient = this.db,
  ): Promise<PushTokenRow | null> {
    const { rows } = await client.query<PushTokenRow>(
      `DELETE FROM push_tokens
       WHERE id = $1::uuid AND user_id = $2::uuid
       RETURNING id, user_id, platform, token, device_label, created_at, last_used_at`,
      [tokenId, userId],
    );
    return rows[0] ?? null;
  }

  /**
   * List all push token rows for a user.
   *
   * @example
   * const tokens = await repo.listPushTokens(userId);
   */
  async listPushTokens(
    userId: UserId,
    client: DatabaseClient = this.db,
  ): Promise<PushTokenRow[]> {
    const { rows } = await client.query<PushTokenRow>(
      `SELECT id, user_id, platform, token, device_label, created_at, last_used_at
       FROM push_tokens
       WHERE user_id = $1::uuid
       ORDER BY created_at DESC`,
      [userId],
    );
    return rows;
  }

  // ── Batched outbox ─────────────────────────────────────────────────────────

  /**
   * Stage a notification in the batched outbox for later flush.
   *
   * @example
   * await repo.insertBatched({ userId, workspaceId, notificationType: 'pr_stale', payload: { ... } });
   */
  async insertBatched(
    input: {
      userId:            UserId;
      workspaceId:       WorkspaceId;
      notificationType:  string;
      payload:           Record<string, unknown>;
    },
    client: DatabaseClient = this.db,
  ): Promise<BatchedOutboxRow> {
    const { rows } = await client.query<BatchedOutboxRow>(
      `INSERT INTO batched_outbox (user_id, workspace_id, notification_type, payload)
       VALUES ($1::uuid, $2::uuid, $3::text, $4::jsonb)
       RETURNING id, user_id, workspace_id, notification_type, payload, enqueued_at, flushed_at`,
      [input.userId, input.workspaceId, input.notificationType, JSON.stringify(input.payload)],
    );
    const row = rows[0];
    if (!row) throw new Error('batched_outbox insert returned no row — invariant violation');
    return row;
  }

  /**
   * Retrieve all unflushed outbox rows for a (user, workspace) pair.
   * Called by the flush worker to compose the daily summary.
   *
   * @example
   * const pending = await repo.getUnflushedBatched(userId, workspaceId);
   */
  async getUnflushedBatched(
    userId:      UserId,
    workspaceId: WorkspaceId,
    client:      DatabaseClient = this.db,
  ): Promise<BatchedOutboxRow[]> {
    const { rows } = await client.query<BatchedOutboxRow>(
      `SELECT id, user_id, workspace_id, notification_type, payload, enqueued_at, flushed_at
       FROM batched_outbox
       WHERE user_id      = $1::uuid
         AND workspace_id = $2::uuid
         AND flushed_at   IS NULL
       ORDER BY enqueued_at ASC`,
      [userId, workspaceId],
    );
    return rows;
  }

  /**
   * Mark a batch of outbox rows as flushed, assigning a shared batch_id so all
   * rows from the same flush pass can be correlated.
   * Uses = ANY($1::uuid[]) per Rules §5.2.3.
   *
   * @example
   * await repo.markBatchedFlushed(['uuid1', 'uuid2'], crypto.randomUUID());
   */
  async markBatchedFlushed(
    ids:     string[],
    batchId: string,
    client:  DatabaseClient = this.db,
  ): Promise<void> {
    if (ids.length === 0) return;
    await client.query(
      `UPDATE batched_outbox
       SET    flushed_at = now(),
              batch_id   = $2::uuid
       WHERE  id = ANY($1::uuid[])
         AND  flushed_at IS NULL`,
      [ids, batchId],
    );
  }

  // ── Delivery tracking (Module 10.2) ───────────────────────────────────────

  /**
   * Insert a delivery attempt row in 'pending' status.
   *
   * @example
   * const row = await repo.insertDelivery({ notificationId: id, channel: 'email' });
   */
  async insertDelivery(
    input:  { notificationId: string; channel: NotificationChannel },
    client: DatabaseClient = this.db,
  ): Promise<NotificationDeliveryRow> {
    const { rows } = await client.query<NotificationDeliveryRow>(
      `INSERT INTO notification_deliveries (notification_id, channel, status)
       VALUES ($1::uuid, $2::text, 'pending')
       RETURNING id, notification_id, channel, status, attempted_at, delivered_at, error`,
      [input.notificationId, input.channel],
    );
    const row = rows[0];
    if (!row) throw new Error('notification_deliveries insert returned no row — invariant violation');
    return row;
  }

  /**
   * Transition a delivery row to a new status.
   *
   * @example
   * await repo.updateDeliveryStatus(deliveryId, 'delivered', new Date(), null);
   */
  async updateDeliveryStatus(
    id:          string,
    status:      NotificationDeliveryStatus,
    deliveredAt: Date | null,
    error:       string | null,
    client:      DatabaseClient = this.db,
  ): Promise<NotificationDeliveryRow> {
    const { rows } = await client.query<NotificationDeliveryRow>(
      `UPDATE notification_deliveries
       SET status = $2::text, delivered_at = $3::timestamptz, error = $4::text
       WHERE id = $1::uuid
       RETURNING id, notification_id, channel, status, attempted_at, delivered_at, error`,
      [id, status, deliveredAt ?? null, error ?? null],
    );
    const row = rows[0];
    if (!row) throw new Error(`notification_deliveries row ${id} not found during status update`);
    return row;
  }

  /**
   * All delivery rows for a notification (admin endpoint).
   *
   * @example
   * const deliveries = await repo.getDeliveriesForNotification(notificationId);
   */
  async getDeliveriesForNotification(
    notificationId: string,
    client:         DatabaseClient = this.db,
  ): Promise<NotificationDeliveryRow[]> {
    const { rows } = await client.query<NotificationDeliveryRow>(
      `SELECT id, notification_id, channel, status, attempted_at, delivered_at, error
       FROM notification_deliveries
       WHERE notification_id = $1::uuid
       ORDER BY attempted_at DESC`,
      [notificationId],
    );
    return rows;
  }

  // ── Push token revocation (Module 10.2) ───────────────────────────────────

  /**
   * Mark one push token as revoked after a token-invalid FCM response.
   * Returns null when already revoked or not found.
   *
   * @example
   * await repo.revokePushToken(tokenId, userId);
   */
  async revokePushToken(
    tokenId: string,
    userId:  UserId,
    client:  DatabaseClient = this.db,
  ): Promise<PushTokenRow | null> {
    const { rows } = await client.query<PushTokenRow>(
      `UPDATE push_tokens
       SET revoked_at = now()
       WHERE id = $1::uuid AND user_id = $2::uuid AND revoked_at IS NULL
       RETURNING id, user_id, platform, token, device_label, created_at, last_used_at, revoked_at`,
      [tokenId, userId],
    );
    return rows[0] ?? null;
  }

  /**
   * All non-revoked push tokens for a user (fan-out for deliver.push worker).
   *
   * @example
   * const tokens = await repo.listActivePushTokens(userId);
   */
  async listActivePushTokens(
    userId: UserId,
    client: DatabaseClient = this.db,
  ): Promise<PushTokenRow[]> {
    const { rows } = await client.query<PushTokenRow>(
      `SELECT id, user_id, platform, token, device_label, created_at, last_used_at, revoked_at
       FROM push_tokens
       WHERE user_id = $1::uuid AND revoked_at IS NULL
       ORDER BY created_at DESC`,
      [userId],
    );
    return rows;
  }

  /**
   * Set the email_deliverable flag on a user (false on hard bounce).
   *
   * @example
   * await repo.updateUserEmailDeliverable(userId, false);
   */
  async updateUserEmailDeliverable(
    userId:      UserId,
    deliverable: boolean,
    client:      DatabaseClient = this.db,
  ): Promise<void> {
    await client.query(
      `UPDATE users SET email_deliverable = $2::boolean WHERE id = $1::uuid`,
      [userId, deliverable],
    );
  }

  /**
   * Mark one notification read with a timestamp. Replaces markRead for 10.2
   * so read_at is captured alongside read=TRUE.
   *
   * @example
   * const updated = await repo.markNotificationReadAt(notificationId, userId, workspaceId);
   */
  async markNotificationReadAt(
    notificationId: string,
    userId:          UserId,
    workspaceId:     WorkspaceId,
    client:          DatabaseClient = this.db,
  ): Promise<NotificationRow | null> {
    const { rows } = await client.query<NotificationRow>(
      `UPDATE notifications
       SET read = TRUE, read_at = now()
       WHERE id           = $1::uuid
         AND user_id      = $2::uuid
         AND workspace_id = $3::uuid
         AND read         = FALSE
       RETURNING
         id, workspace_id, user_id, type, channel, payload,
         source_anomaly_id::text AS source_anomaly_id,
         source_kudos_id::text   AS source_kudos_id,
         source_report_id::text  AS source_report_id,
         source_insight_id::text AS source_insight_id,
         expires_at, read, read_at, delivered_at, created_at`,
      [notificationId, userId, workspaceId],
    );
    return rows[0] ?? null;
  }

  // ── Notification centre — user-scoped (Module 10.4) ──────────────────────

  /**
   * Paginated list of notifications across ALL workspaces for the authenticated
   * user. Used by the global notification centre (not workspace dashboard).
   *
   * @example
   * const rows = await repo.listNotificationsForUser({
   *   userId, typeFilter: 'critical_anomaly', readFilter: false,
   *   fromDate: new Date('2026-06-01'), limit: 25,
   * });
   */
  async listNotificationsForUser(input: {
    userId:       UserId;
    typeFilter?:  string | null;
    readFilter?:  boolean | null;
    fromDate?:    Date | null;
    toDate?:      Date | null;
    cursor?:      { createdAt: Date; id: string } | null;
    limit:        number;
  }, client: DatabaseClient = this.db): Promise<NotificationRow[]> {
    const { rows } = await client.query<NotificationRow>(
      `SELECT
         id, workspace_id, user_id, type, channel, payload,
         source_anomaly_id::text  AS source_anomaly_id,
         source_kudos_id::text    AS source_kudos_id,
         source_report_id::text   AS source_report_id,
         source_insight_id::text  AS source_insight_id,
         expires_at, read, read_at, delivered_at, created_at
       FROM notifications
       WHERE user_id = $1::uuid
         AND ($2::text        IS NULL OR type        = $2::text)
         AND ($3::boolean     IS NULL OR read        = $3::boolean)
         AND ($4::timestamptz IS NULL OR created_at >= $4::timestamptz)
         AND ($5::timestamptz IS NULL OR created_at <= $5::timestamptz)
         AND (
           $6::timestamptz IS NULL
           OR created_at < $6::timestamptz
           OR (created_at = $6::timestamptz AND id < $7::uuid)
         )
       ORDER BY created_at DESC, id DESC
       LIMIT $8::int`,
      [
        input.userId,
        input.typeFilter  ?? null,
        input.readFilter  ?? null,
        input.fromDate    ?? null,
        input.toDate      ?? null,
        input.cursor?.createdAt ?? null,
        input.cursor?.id        ?? null,
        input.limit,
      ],
    );
    return rows;
  }

  /**
   * Count unread notifications for badge display. Optional workspace/date
   * filters so the badge stays consistent with a filtered view.
   *
   * @example
   * const { unreadCount } = await repo.countUnreadForUser(userId);
   */
  async countUnreadForUser(input: {
    userId:       UserId;
    workspaceId?: WorkspaceId | null;
    fromDate?:    Date | null;
    toDate?:      Date | null;
  }, client: DatabaseClient = this.db): Promise<{ unreadCount: number }> {
    const { rows } = await client.query<{ unread_count: number }>(
      `SELECT count(*)::int AS unread_count
       FROM notifications
       WHERE user_id  = $1::uuid
         AND read     = FALSE
         AND ($2::uuid        IS NULL OR workspace_id = $2::uuid)
         AND ($3::timestamptz IS NULL OR created_at  >= $3::timestamptz)
         AND ($4::timestamptz IS NULL OR created_at  <= $4::timestamptz)`,
      [input.userId, input.workspaceId ?? null, input.fromDate ?? null, input.toDate ?? null],
    );
    return { unreadCount: rows[0]?.unread_count ?? 0 };
  }

  /**
   * Idempotent mark-read for the notification centre (user-scoped, no workspace check).
   * Uses CTE: UPDATE where read=FALSE, then unconditionally SELECT current row.
   * Returns null only when the notification does not exist or belongs to another user.
   *
   * @example
   * const row = await repo.markReadUserScoped(notificationId, userId);
   */
  async markReadUserScoped(
    notificationId: string,
    userId:          UserId,
    client:          DatabaseClient = this.db,
  ): Promise<NotificationRow | null> {
    const { rows } = await client.query<NotificationRow>(
      `WITH maybe_updated AS (
         UPDATE notifications
         SET    read    = TRUE,
                read_at = now()
         WHERE  id      = $1::uuid
           AND  user_id = $2::uuid
           AND  read    = FALSE
         RETURNING id
       )
       SELECT
         n.id, n.workspace_id, n.user_id, n.type, n.channel, n.payload,
         n.source_anomaly_id::text AS source_anomaly_id,
         n.source_kudos_id::text   AS source_kudos_id,
         n.source_report_id::text  AS source_report_id,
         n.source_insight_id::text AS source_insight_id,
         n.expires_at, n.read, n.read_at, n.delivered_at, n.created_at
       FROM notifications n
       WHERE n.id      = $1::uuid
         AND n.user_id = $2::uuid`,
      [notificationId, userId],
    );
    return rows[0] ?? null;
  }

  /**
   * Bulk mark-read for POST /api/v1/notifications/read-all.
   * Optional workspaceId and type filters. Returns how many were actually flipped.
   *
   * @example
   * const { updatedCount } = await repo.markAllReadFiltered(userId, { workspaceId, type: 'pr_stale' });
   */
  async markAllReadFiltered(
    userId: UserId,
    filters: { workspaceId?: WorkspaceId | null; type?: string | null },
    client: DatabaseClient = this.db,
  ): Promise<{ updatedCount: number }> {
    const { rows } = await client.query<{ updated_count: number }>(
      `WITH updated AS (
         UPDATE notifications
         SET    read    = TRUE,
                read_at = now()
         WHERE  user_id = $1::uuid
           AND  read    = FALSE
           AND  ($2::uuid IS NULL OR workspace_id = $2::uuid)
           AND  ($3::text IS NULL OR type         = $3::text)
         RETURNING id
       )
       SELECT count(*)::int AS updated_count FROM updated`,
      [userId, filters.workspaceId ?? null, filters.type ?? null],
    );
    return { updatedCount: rows[0]?.updated_count ?? 0 };
  }

  // ── Retention ──────────────────────────────────────────────────────────────

  /**
   * Delete one batch of notifications older than 90 days.
   * Returns deleted_count; caller loops until 0 to avoid long table locks.
   * notification_deliveries rows cascade automatically.
   *
   * @example
   * let n: number;
   * do { ({ deletedCount: n } = await repo.deleteOldNotificationsBatched(10000)); } while (n > 0);
   */
  async deleteOldNotificationsBatched(
    batchSize: number,
    client:    DatabaseClient = this.db,
  ): Promise<{ deletedCount: number }> {
    const { rows } = await client.query<{ deleted_count: number }>(
      `WITH deleted AS (
         DELETE FROM notifications
         WHERE id IN (
           SELECT id FROM notifications
           WHERE  created_at < now() - interval '90 days'
           LIMIT  $1::int
           FOR UPDATE SKIP LOCKED
         )
         RETURNING id
       )
       SELECT count(*)::int AS deleted_count FROM deleted`,
      [batchSize],
    );
    return { deletedCount: rows[0]?.deleted_count ?? 0 };
  }

  /**
   * Delete one batch of flushed batched_outbox rows older than 30 days.
   * Returns deleted_count; caller loops until 0.
   *
   * @example
   * let n: number;
   * do { ({ deletedCount: n } = await repo.deleteOldBatchedOutbox(10000)); } while (n > 0);
   */
  async deleteOldBatchedOutbox(
    batchSize: number,
    client:    DatabaseClient = this.db,
  ): Promise<{ deletedCount: number }> {
    const { rows } = await client.query<{ deleted_count: number }>(
      `WITH deleted AS (
         DELETE FROM batched_outbox
         WHERE id IN (
           SELECT id FROM batched_outbox
           WHERE  flushed_at IS NOT NULL
             AND  flushed_at < now() - interval '30 days'
           LIMIT  $1::int
           FOR UPDATE SKIP LOCKED
         )
         RETURNING id
       )
       SELECT count(*)::int AS deleted_count FROM deleted`,
      [batchSize],
    );
    return { deletedCount: rows[0]?.deleted_count ?? 0 };
  }

  /**
   * @deprecated Use deleteOldNotificationsBatched. Kept for backward compat.
   */
  async deleteOldNotifications(
    _retentionInterval: string,
    client:             DatabaseClient = this.db,
  ): Promise<{ deletedCount: number }> {
    return this.deleteOldNotificationsBatched(10_000, client);
  }
}
