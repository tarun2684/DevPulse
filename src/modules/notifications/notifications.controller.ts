/**
 * notifications.controller.ts — REST controllers for Module 10.1 (PRD §10).
 *
 * Endpoints:
 *   GET    /api/v1/workspaces/:workspaceId/notifications
 *   PATCH  /api/v1/workspaces/:workspaceId/notifications/:id/read
 *   POST   /api/v1/workspaces/:workspaceId/notifications/read-all
 *   GET    /api/v1/notifications/preferences
 *   PATCH  /api/v1/notifications/preferences
 *   POST   /api/v1/me/push-tokens
 *   DELETE /api/v1/me/push-tokens/:tokenId
 *
 * Rules §7.6 — controllers validate input, invoke a service, format output.
 *   No business logic here.
 * Rules §8.1.5 — response fields declared in OpenAPI schema only; serializer
 *   projects through typed shapes before returning.
 * Rules §8.3.1 — every request validated at the controller boundary with Zod.
 *
 * User-scoped endpoints (Module 10.4 — notification centre):
 *   GET    /api/v1/notifications
 *   PATCH  /api/v1/notifications/:id/read
 *   POST   /api/v1/notifications/read-all
 */

import { z } from 'zod';
import type { Request, Response, NextFunction } from 'express';
import { AppError } from '../../shared/errors/codes.js';
import { ERROR_CODES } from '../../shared/errors/codes.js';
import type { NotificationsService } from './notifications.service.js';
import type { NotificationsRepository } from './notifications.repository.js';
import { ZodNotificationType } from './types.js';
import type { UserId, WorkspaceId } from '../../shared/types/branded.js';

// ── Request schemas ───────────────────────────────────────────────────────────

/** GET /notifications (user-scoped) query params */
const ListUserNotificationsQuerySchema = z.object({
  type:   ZodNotificationType.optional(),
  read:   z.enum(['true', 'false']).optional().transform(v => v === undefined ? undefined : v === 'true'),
  from:   z.string().datetime({ offset: true }).optional(),
  to:     z.string().datetime({ offset: true }).optional(),
  cursor: z.string().optional(),
  limit:  z.coerce.number().int().min(1).max(100).default(25),
});

/** POST /api/v1/notifications/read-all request body */
const ReadAllNotificationsBodySchema = z.object({
  workspaceId: z.string().uuid().optional(),
  type:        ZodNotificationType.optional(),
});

/** GET /workspaces/:id/notifications query params */
const ListNotificationsQuerySchema = z.object({
  type:   ZodNotificationType.optional(),
  read:   z.enum(['true', 'false']).optional().transform(v => v === undefined ? undefined : v === 'true'),
  cursor: z.string().optional(),
  limit:  z.coerce.number().int().min(1).max(100).default(25),
});

/** PATCH /preferences request body */
const PatchPreferencesBodySchema = z.object({
  /**
   * Array of per-type preference objects. Each PATCH replaces the full
   * preference for that type atomically (upsert semantics).
   * @example [{ type: "pr_stale", email_enabled: true, in_app_enabled: true, push_enabled: false, frequency: "immediate", quiet_hours_start: "22:00", quiet_hours_end: "07:00", timezone: "America/New_York" }]
   */
  preferences: z.array(
    z.object({
      type:                ZodNotificationType,
      email_enabled:       z.boolean(),
      in_app_enabled:      z.boolean(),
      push_enabled:        z.boolean(),
      frequency:           z.enum(['immediate', 'batched']),
      /** HH:MM — set both or neither. @example "22:00" */
      quiet_hours_start:   z.string().regex(/^\d{2}:\d{2}$/).nullable(),
      /** HH:MM — set both or neither. @example "07:00" */
      quiet_hours_end:     z.string().regex(/^\d{2}:\d{2}$/).nullable(),
      /**
       * IANA timezone for quiet-hours evaluation. null = inherit workspace timezone.
       * @example "America/New_York"
       */
      timezone:            z.string().min(1).max(64).nullable().optional(),
    })
      // Cross-field: quiet hours require both start and end together.
      .refine(
        p => (p.quiet_hours_start === null) === (p.quiet_hours_end === null),
        { message: 'quiet_hours_start and quiet_hours_end must both be set or both be null.' },
      ),
  ).min(1).max(20),
});

/** POST /me/push-tokens request body */
const RegisterPushTokenBodySchema = z.object({
  /**
   * Device platform identifier.
   * @example "fcm_android"
   */
  platform:     z.enum(['fcm_android', 'apns_ios', 'fcm_ios']),
  /**
   * Push token from OS/FCM registration.
   * @example "dXQ5ZkFBQUFBQUFB..."
   */
  token:        z.string().min(1).max(512),
  /**
   * Optional human label for device management.
   * @example "Pixel 9 Pro"
   */
  device_label: z.string().min(1).max(100).nullable().optional(),
});

// ── Serializers ───────────────────────────────────────────────────────────────

function serializeNotification(row: {
  id: string;
  workspace_id: unknown;
  user_id: unknown;
  type: string;
  channel: string;
  payload: unknown;
  source_anomaly_id: string | null;
  source_kudos_id: string | null;
  source_report_id: string | null;
  source_insight_id: string | null;
  expires_at: Date | null;
  read: boolean;
  read_at?: Date | null;
  delivered_at: Date | null;
  created_at: Date;
}) {
  return {
    id:                row.id,
    type:              row.type,
    channel:           row.channel,
    payload:           row.payload,
    source_anomaly_id: row.source_anomaly_id,
    source_kudos_id:   row.source_kudos_id,
    source_report_id:  row.source_report_id,
    source_insight_id: row.source_insight_id,
    expires_at:        row.expires_at?.toISOString() ?? null,
    read:              row.read,
    read_at:           row.read_at?.toISOString() ?? null,
    delivered_at:      row.delivered_at?.toISOString() ?? null,
    created_at:        row.created_at.toISOString(),
  };
}

function serializeDelivery(row: {
  id: string;
  notification_id: string;
  channel: string;
  status: string;
  attempted_at: Date;
  delivered_at: Date | null;
  error: string | null;
}) {
  return {
    id:              row.id,
    notification_id: row.notification_id,
    channel:         row.channel,
    status:          row.status,
    attempted_at:    row.attempted_at.toISOString(),
    delivered_at:    row.delivered_at?.toISOString() ?? null,
    error:           row.error,
  };
}

function serializePreference(pref: {
  notification_type: string;
  email_enabled: boolean;
  in_app_enabled: boolean;
  push_enabled: boolean;
  frequency: string;
  quiet_hours_start: string | null;
  quiet_hours_end: string | null;
  timezone?: string | null;
}) {
  return {
    type:              pref.notification_type,
    email_enabled:     pref.email_enabled,
    in_app_enabled:    pref.in_app_enabled,
    push_enabled:      pref.push_enabled,
    frequency:         pref.frequency,
    quiet_hours_start: pref.quiet_hours_start,
    quiet_hours_end:   pref.quiet_hours_end,
    timezone:          pref.timezone ?? null,
  };
}

function serializePushToken(row: {
  id: string;
  platform: string;
  token: string;
  device_label: string | null;
  created_at: Date;
  last_used_at: Date | null;
}) {
  return {
    id:           row.id,
    platform:     row.platform,
    token:        row.token,
    device_label: row.device_label,
    created_at:   row.created_at.toISOString(),
    last_used_at: row.last_used_at?.toISOString() ?? null,
  };
}

// ── Controller factory ────────────────────────────────────────────────────────

export function createNotificationsController(
  service: NotificationsService,
  repo:    NotificationsRepository,
) {

  /**
   * GET /api/v1/workspaces/:workspaceId/notifications
   * List notifications for the authenticated user in the given workspace.
   * Cursor-based pagination (Rules §8.1.4 — max page 100).
   *
   * @example GET /api/v1/workspaces/ws-uuid/notifications?type=critical_anomaly&read=false&limit=25
   */
  async function listNotifications(req: Request, res: Response, next: NextFunction) {
    try {
      const userId      = req.user!.id as UserId;
      const workspaceId = req.params['workspaceId'] as WorkspaceId;

      const query = ListNotificationsQuerySchema.parse(req.query);

      let cursor: { createdAt: Date; id: string } | null = null;
      if (query.cursor) {
        try {
          const decoded = JSON.parse(Buffer.from(query.cursor, 'base64').toString('utf8')) as {
            createdAt: string;
            id: string;
          };
          cursor = { createdAt: new Date(decoded.createdAt), id: decoded.id };
        } catch {
          throw new AppError(ERROR_CODES.VALIDATION_ERROR, 'Invalid cursor value.');
        }
      }

      const { items, nextCursor } = await service.listNotifications({
        userId,
        workspaceId,
        typeFilter: query.type,
        readFilter: query.read,
        cursor,
        limit:      query.limit,
      });

      res.json({
        items:      items.map(serializeNotification),
        nextCursor,
      });
    } catch (err) {
      next(err);
    }
  }

  /**
   * PATCH /api/v1/workspaces/:workspaceId/notifications/:id/read
   * Mark a single notification as read (ownership-scoped).
   *
   * @example PATCH /api/v1/workspaces/ws-uuid/notifications/notif-uuid/read
   */
  async function markNotificationRead(req: Request, res: Response, next: NextFunction) {
    try {
      const userId          = req.user!.id as UserId;
      const workspaceId     = req.params['workspaceId'] as WorkspaceId;
      const notificationId  = req.params['id'];

      if (!notificationId) {
        throw new AppError(ERROR_CODES.VALIDATION_ERROR, 'Notification id is required.');
      }

      const updated = await repo.markNotificationReadAt(notificationId, userId, workspaceId);
      if (!updated) {
        throw new AppError(ERROR_CODES.NOTIFICATION_NOT_FOUND);
      }

      res.json({ notification: serializeNotification(updated) });
    } catch (err) {
      next(err);
    }
  }

  /**
   * POST /api/v1/workspaces/:workspaceId/notifications/read-all
   * Mark all unread notifications as read for the user in the workspace.
   *
   * @example POST /api/v1/workspaces/ws-uuid/notifications/read-all
   */
  async function markAllRead(req: Request, res: Response, next: NextFunction) {
    try {
      const userId      = req.user!.id as UserId;
      const workspaceId = req.params['workspaceId'] as WorkspaceId;

      const { count } = await service.markAllRead(userId, workspaceId);
      res.json({ marked_read: count });
    } catch (err) {
      next(err);
    }
  }

  /**
   * GET /api/v1/notifications/preferences
   * Retrieve all per-type preferences for the authenticated user,
   * with registry defaults filled in for types not yet explicitly configured.
   *
   * @example GET /api/v1/notifications/preferences
   */
  async function getPreferences(req: Request, res: Response, next: NextFunction) {
    try {
      const userId = req.user!.id as UserId;
      const prefs  = await service.getPreferences(userId);
      res.json({ preferences: prefs.map(serializePreference) });
    } catch (err) {
      next(err);
    }
  }

  /**
   * PATCH /api/v1/notifications/preferences
   * Upsert one or more per-type preference rows for the authenticated user.
   * Each entry fully replaces the preference for that notification type.
   *
   * @example
   * PATCH /api/v1/notifications/preferences
   * Body: { "preferences": [{ "type": "pr_stale", "email_enabled": true, "in_app_enabled": true, "push_enabled": false, "frequency": "immediate", "quiet_hours_start": "22:00", "quiet_hours_end": "07:00" }] }
   */
  async function patchPreferences(req: Request, res: Response, next: NextFunction) {
    try {
      const userId = req.user!.id as UserId;
      const body   = PatchPreferencesBodySchema.parse(req.body);

      const updated = await Promise.all(
        body.preferences.map(p =>
          service.upsertPreference({
            userId,
            notificationType: p.type,
            actorUserId:      userId,
            emailEnabled:     p.email_enabled,
            inAppEnabled:     p.in_app_enabled,
            pushEnabled:      p.push_enabled,
            frequency:        p.frequency,
            quietHoursStart:  p.quiet_hours_start,
            quietHoursEnd:    p.quiet_hours_end,
            timezone:         p.timezone ?? null,
          }),
        ),
      );

      res.json({ preferences: updated.map(serializePreference) });
    } catch (err) {
      next(err);
    }
  }

  /**
   * POST /api/v1/me/push-tokens
   * Register a mobile device push token for the authenticated user.
   * Idempotent on (user_id, token) — re-registration updates device_label
   * and last_used_at.
   *
   * @example
   * POST /api/v1/me/push-tokens
   * Body: { "platform": "fcm_android", "token": "dXQ5ZkFBQUFBQUFB...", "device_label": "Pixel 9 Pro" }
   */
  async function registerPushToken(req: Request, res: Response, next: NextFunction) {
    try {
      const userId = req.user!.id as UserId;
      const body   = RegisterPushTokenBodySchema.parse(req.body);

      const token = await service.registerPushToken({
        userId,
        platform:    body.platform,
        token:       body.token,
        deviceLabel: body.device_label ?? null,
      });

      res.status(201).json({ push_token: serializePushToken(token) });
    } catch (err) {
      next(err);
    }
  }

  /**
   * DELETE /api/v1/me/push-tokens/:tokenId
   * Remove a registered push token, scoped to the owning user.
   *
   * @example DELETE /api/v1/me/push-tokens/token-uuid
   */
  async function deletePushToken(req: Request, res: Response, next: NextFunction) {
    try {
      const userId  = req.user!.id as UserId;
      const tokenId = req.params['tokenId'];

      if (!tokenId) {
        throw new AppError(ERROR_CODES.VALIDATION_ERROR, 'Token id is required.');
      }

      const deleted = await service.deletePushToken(tokenId, userId);
      if (!deleted) {
        throw new AppError(ERROR_CODES.PUSH_TOKEN_NOT_FOUND);
      }

      res.status(204).send();
    } catch (err) {
      next(err);
    }
  }

  // ── User-scoped notification centre (Module 10.4) ──────────────────────────

  /**
   * GET /api/v1/notifications
   * Paginated notification list for the authenticated user across ALL workspaces.
   * Used by the global notification centre — not the per-workspace dashboard.
   * Includes `unread_count` for badge display.
   *
   * @example GET /api/v1/notifications?read=false&type=critical_anomaly&limit=25
   */
  async function listUserNotifications(req: Request, res: Response, next: NextFunction) {
    try {
      const userId = req.user!.id as UserId;
      const query  = ListUserNotificationsQuerySchema.parse(req.query);

      const { items, nextCursor, unreadCount } = await service.listNotificationsForUser({
        userId,
        typeFilter: query.type    ?? null,
        readFilter: query.read    ?? null,
        fromDate:   query.from    ? new Date(query.from) : null,
        toDate:     query.to      ? new Date(query.to)   : null,
        cursor:     query.cursor  ?? null,
        limit:      query.limit,
      });

      res.json({
        items:        items.map(serializeNotification),
        nextCursor,
        unread_count: unreadCount,
      });
    } catch (err) {
      next(err);
    }
  }

  /**
   * PATCH /api/v1/notifications/:id/read
   * Idempotent mark-read for the notification centre. User-scoped (no workspace
   * check). Returns 200 whether the notification was already read or not.
   *
   * @example PATCH /api/v1/notifications/notif-uuid/read
   */
  async function markUserNotificationRead(req: Request, res: Response, next: NextFunction) {
    try {
      const userId         = req.user!.id as UserId;
      const notificationId = req.params['id'];

      if (!notificationId) {
        throw new AppError(ERROR_CODES.VALIDATION_ERROR, 'Notification id is required.');
      }

      const row = await service.markReadUserScoped(notificationId, userId);
      if (!row) {
        throw new AppError(ERROR_CODES.NOTIFICATION_NOT_FOUND);
      }

      res.json({ notification: serializeNotification(row) });
    } catch (err) {
      next(err);
    }
  }

  /**
   * POST /api/v1/notifications/read-all
   * Bulk mark-read with optional workspaceId and type filters.
   * Returns count of rows actually updated (already-read rows not counted).
   * Does NOT write an audit log per PRD §10.4.
   *
   * @example
   * POST /api/v1/notifications/read-all
   * Body: { "workspaceId": "ws-uuid", "type": "pr_stale" }
   */
  async function markAllUserNotificationsRead(req: Request, res: Response, next: NextFunction) {
    try {
      const userId = req.user!.id as UserId;
      const body   = ReadAllNotificationsBodySchema.parse(req.body);

      const { updatedCount } = await service.markAllReadFiltered(userId, {
        workspaceId: body.workspaceId ?? null,
        type:        body.type        ?? null,
      });

      res.json({ marked_read: updatedCount });
    } catch (err) {
      next(err);
    }
  }

  /**
   * GET /api/v1/workspaces/:workspaceId/notifications/:id/deliveries
   * List delivery attempts for a single notification. Admin-only endpoint for
   * operational debugging — returns delivery status per channel.
   * No consent guard: delivery metadata is operational data, not developer data.
   *
   * @example GET /api/v1/workspaces/ws-uuid/notifications/notif-uuid/deliveries
   */
  async function getNotificationDeliveries(req: Request, res: Response, next: NextFunction) {
    try {
      const notificationId = req.params['id'];

      if (!notificationId) {
        throw new AppError(ERROR_CODES.VALIDATION_ERROR, 'Notification id is required.');
      }

      const deliveries = await repo.getDeliveriesForNotification(notificationId);
      res.json({ deliveries: deliveries.map(serializeDelivery) });
    } catch (err) {
      next(err);
    }
  }

  return {
    // workspace-scoped (dashboard)
    listNotifications,
    markNotificationRead,
    markAllRead,
    getPreferences,
    patchPreferences,
    registerPushToken,
    deletePushToken,
    getNotificationDeliveries,
    // user-scoped (notification centre, 10.4)
    listUserNotifications,
    markUserNotificationRead,
    markAllUserNotificationsRead,
  };
}
