/**
 * snapshots.schemas.ts — Zod schemas for Module 13.4 Shareable Snapshots.
 *
 * View kinds:
 *   team       — workspace-level team KPI snapshot; scope = { dateRange }
 *   project    — single project KPI snapshot; scope = { dateRange, projectId }
 *   individual — single developer's KPIs; scope = { dateRange, membershipId }
 *               ONLY allowed when the developer has individual_consent at
 *               creation time — enforced in SnapshotsService.materialize().
 *
 * Rendered payload is opaque JSONB stored as-is; the schema mirrors what the
 * dashboard services return, but we do not re-validate it on read (it was
 * validated at write time and is immutable).
 */

import { z } from 'zod';

// ── View kind ─────────────────────────────────────────────────────────────────

export const VIEW_KINDS = ['team', 'project', 'individual'] as const;
export type ViewKind = (typeof VIEW_KINDS)[number];
export const ViewKindSchema = z.enum(VIEW_KINDS);

// ── Date range ────────────────────────────────────────────────────────────────

const DateRangeSchema = z.object({
  fromDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'ISO date YYYY-MM-DD'),
  toDate:   z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'ISO date YYYY-MM-DD'),
}).refine(
  (d) => d.fromDate <= d.toDate,
  { message: 'fromDate must be on or before toDate', path: ['fromDate'] },
);

// ── Per-kind scope schemas ────────────────────────────────────────────────────

export const TeamScopeSchema = z.object({
  kind:      z.literal('team'),
  dateRange: DateRangeSchema,
});

export const ProjectScopeSchema = z.object({
  kind:      z.literal('project'),
  dateRange: DateRangeSchema,
  projectId: z.string().uuid(),
});

export const IndividualScopeSchema = z.object({
  kind:         z.literal('individual'),
  dateRange:    DateRangeSchema,
  membershipId: z.string().uuid(),
});

export const SnapshotScopeSchema = z.discriminatedUnion('kind', [
  TeamScopeSchema,
  ProjectScopeSchema,
  IndividualScopeSchema,
]);

export type SnapshotScope = z.infer<typeof SnapshotScopeSchema>;

// ── Create request ────────────────────────────────────────────────────────────

const MIN_EXPIRES_DAYS = 1;
const MAX_EXPIRES_DAYS = 90;
const DEFAULT_EXPIRES_DAYS = 30;

export const CreateSnapshotRequestSchema = z.object({
  viewKind:     ViewKindSchema,
  scope:        SnapshotScopeSchema,
  expiresInDays: z
    .number()
    .int()
    .min(MIN_EXPIRES_DAYS)
    .max(MAX_EXPIRES_DAYS)
    .default(DEFAULT_EXPIRES_DAYS)
    .optional(),
}).refine(
  (r) => r.scope.kind === r.viewKind,
  { message: 'scope.kind must match viewKind', path: ['scope'] },
);

export type CreateSnapshotRequest = z.infer<typeof CreateSnapshotRequestSchema>;

// ── Extend request ────────────────────────────────────────────────────────────

export const ExtendSnapshotRequestSchema = z.object({
  additionalDays: z.number().int().min(1).max(MAX_EXPIRES_DAYS),
});

export type ExtendSnapshotRequest = z.infer<typeof ExtendSnapshotRequestSchema>;

// ── Path param schemas ────────────────────────────────────────────────────────

export const WorkspaceIdParamSchema = z.object({
  workspaceId: z.string().uuid(),
});

export const SnapshotIdParamSchema = z.object({
  workspaceId: z.string().uuid(),
  snapshotId:  z.string().uuid(),
});

export const SnapshotTokenParamSchema = z.object({
  token: z.string().min(1).max(128),
});

// ── List query ────────────────────────────────────────────────────────────────

export const SnapshotsListQuerySchema = z.object({
  cursor:    z.string().optional(),
  page_size: z.coerce.number().int().min(1).max(100).default(20),
});

export type SnapshotsListQuery = z.infer<typeof SnapshotsListQuerySchema>;

// ── Response shapes ───────────────────────────────────────────────────────────

/**
 * Returned by POST /workspaces/:id/snapshots.
 * The raw token is shown ONCE and cannot be recovered.
 *
 * @example
 * {
 *   "snapshotId": "d1e2f3a4-b5c6-4d7e-8f9a-0b1c2d3e4f5a",
 *   "shareUrl": "/api/v1/snapshots/Zm9vYmFyYmF6cXV4eHh4...",
 *   "expiresAt": "2026-08-09T09:00:00.000Z"
 * }
 */
export interface CreateSnapshotResponse {
  snapshotId: string;
  shareUrl:   string;
  expiresAt:  string;
}

/**
 * Returned by the public GET /api/v1/snapshots/:token endpoint.
 * Contains the frozen rendered_payload from creation time.
 *
 * @example
 * {
 *   "snapshotId": "d1e2f3a4-b5c6-4d7e-8f9a-0b1c2d3e4f5a",
 *   "viewKind": "team",
 *   "scope": { "kind": "team", "dateRange": { "fromDate": "2026-07-01", "toDate": "2026-07-10" } },
 *   "renderedPayload": { ... },
 *   "createdAt": "2026-07-10T09:00:00.000Z",
 *   "expiresAt": "2026-08-09T09:00:00.000Z"
 * }
 */
export interface PublicSnapshotResponse {
  snapshotId:      string;
  viewKind:        ViewKind;
  scope:           SnapshotScope;
  renderedPayload: Record<string, unknown>;
  createdAt:       string;
  expiresAt:       string;
}

/**
 * Snapshot summary row in the workspace list (no raw token, no rendered_payload).
 *
 * @example
 * {
 *   "id": "d1e2f3a4-b5c6-4d7e-8f9a-0b1c2d3e4f5a",
 *   "workspaceId": "3fa85f64-5717-4562-b3fc-2c963f66afa6",
 *   "viewKind": "project",
 *   "scope": { "kind": "project", "dateRange": {...}, "projectId": "..." },
 *   "createdAt": "2026-07-10T09:00:00.000Z",
 *   "expiresAt": "2026-08-09T09:00:00.000Z",
 *   "extendedCount": 0,
 *   "revokedAt": null,
 *   "viewCount": 4,
 *   "lastViewedAt": "2026-07-10T12:00:00.000Z"
 * }
 */
export interface SnapshotSummary {
  id:              string;
  workspaceId:     string;
  createdByUserId: string | null;
  viewKind:        ViewKind;
  scope:           SnapshotScope;
  createdAt:       string;
  expiresAt:       string;
  extendedCount:   number;
  revokedAt:       string | null;
  viewCount:       number;
  lastViewedAt:    string | null;
}

export interface SnapshotsListResponse {
  workspaceId: string;
  items:       SnapshotSummary[];
  nextCursor:  string | null;
}
