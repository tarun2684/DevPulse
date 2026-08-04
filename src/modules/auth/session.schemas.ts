/**
 * Zod schemas for Module 14.4 Session Management endpoints.
 *
 * GET  /api/v1/me/sessions         → SessionListResponse
 * DELETE /api/v1/me/sessions/:id   → 204
 * DELETE /api/v1/me/sessions/others → 204
 * DELETE /api/v1/me/sessions/all   → 204
 */

import { z } from 'zod';

// ---------------------------------------------------------------------------
// Session list item
// ---------------------------------------------------------------------------

/**
 * A single active session as returned by GET /api/v1/me/sessions.
 *
 * @example
 * {
 *   "id": "550e8400-e29b-41d4-a716-446655440000",
 *   "deviceLabel": "Chrome on macOS",
 *   "parsedPlatform": "web",
 *   "parsedLocation": "Mumbai",
 *   "ip": "192.168.*.*",
 *   "userAgent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)...",
 *   "createdAt": "2026-07-01T09:00:00.000Z",
 *   "lastActive": "2026-07-13T10:30:00.000Z",
 *   "expiresAt": "2026-07-20T09:00:00.000Z",
 *   "isCurrent": true
 * }
 */
export const SessionListItemSchema = z.object({
  /** Session UUID — use to target DELETE /me/sessions/:id. */
  id:              z.string().uuid(),
  /** Optional human-readable label set at login (e.g. browser + OS from UA). */
  deviceLabel:     z.string().nullable(),
  /** Coarse platform derived from User-Agent at login time. */
  parsedPlatform:  z.enum(['web', 'ios', 'android', 'api', 'unknown']).nullable(),
  /** Best-effort city from login IP (nullable when unresolvable or private IP). */
  parsedLocation:  z.string().nullable(),
  /** Login IP with last two octets masked for privacy (e.g. 192.168.*.*). */
  ip:              z.string().nullable(),
  /**
   * Truncated User-Agent string (first 120 chars).
   * Full string is stored server-side; truncation is display-only.
   */
  userAgent:       z.string().nullable(),
  /** When the session was first created (login time). */
  createdAt:       z.string().datetime(),
  /** Last authenticated request timestamp. */
  lastActive:      z.string().datetime(),
  /** Absolute expiry — session is invalid regardless of activity after this. */
  expiresAt:       z.string().datetime(),
  /** True when this session is the one making the current request. */
  isCurrent:       z.boolean(),
});

export type SessionListItem = z.infer<typeof SessionListItemSchema>;

// ---------------------------------------------------------------------------
// Session list response
// ---------------------------------------------------------------------------

/**
 * Response body for GET /api/v1/me/sessions.
 *
 * @example
 * {
 *   "sessions": [ { ... }, { ... } ]
 * }
 */
export const SessionListResponseSchema = z.object({
  sessions: z.array(SessionListItemSchema),
});

export type SessionListResponse = z.infer<typeof SessionListResponseSchema>;
