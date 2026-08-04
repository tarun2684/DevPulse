/**
 * Workspaces controller — route handlers for PRD Module 1.1.
 *
 * Route map (all under /api/v1):
 *   POST   /workspaces                        createWorkspace
 *   GET    /workspaces                        listWorkspaces
 *   GET    /workspaces/:workspaceId           getWorkspace
 *   PATCH  /workspaces/:workspaceId           updateWorkspace        (admin)
 *   DELETE /workspaces/:workspaceId           deleteWorkspace        (admin)
 *   PATCH  /workspaces/:workspaceId/flags     patchWorkspaceFlags    (admin)
 *   POST   /workspaces/:workspaceId/logo      uploadLogo             (admin, multipart)
 *   DELETE /workspaces/:workspaceId/logo      removeLogo             (admin)
 *
 * Access control summary:
 *   POST   /workspaces        — any authenticated user (becomes admin)
 *   GET    /workspaces        — any authenticated user (filters to their workspaces)
 *   GET    /workspaces/:id    — any active member of that workspace (404 for non-members)
 *                               admin/manager callers receive WorkspaceSettingsResponse
 *   PATCH/DELETE/flags/logo   — admin role only (RbacGuard applied at route registration)
 *
 * No ConsentGuard — workspace configuration is not individual developer data.
 *
 * Rules §8.1.5 — never return data outside the OpenAPI response schema.
 * Rules §8.3.1 — every request validated with Zod at this boundary.
 * Rules §3.11  — no console.log.
 */

import { z }                             from 'zod';
import { AppError, buildErrorEnvelope }  from '../../shared/errors/codes.js';
import type { Request, Response }        from '../http/types.js';
import type { WorkspacesService }        from './workspaces.service.js';
import type { WorkspaceId, UserId }      from '../../shared/types/branded.js';
import {
  CreateWorkspaceBodySchema,
  UpdateWorkspaceBodySchema,
  DeleteWorkspaceBodySchema,
  PatchWorkspaceFlagsBodySchema,
  LOGO_ALLOWED_MIME_TYPES,
  LOGO_MAX_BYTES,
} from './workspaces.schemas.js';

// ---------------------------------------------------------------------------
// Path param schemas (Rules §8.3.2 — validate path params separately)
// ---------------------------------------------------------------------------

const WorkspaceIdParamSchema = z.object({
  workspaceId: z.string().uuid(),
});

// ---------------------------------------------------------------------------
// POST /workspaces
// Auth: any authenticated user (no workspace membership required yet)
// ---------------------------------------------------------------------------

/**
 * @openapi POST /api/v1/workspaces
 * Creates a new workspace.  The authenticated user automatically becomes
 * the workspace admin (active membership, role = 'admin').
 *
 * @example
 * POST /api/v1/workspaces
 * { "name": "Acme Engineering", "timezone": "Asia/Calcutta", "industry_tag": "fintech" }
 * → 201 { id, slug, name, timezone, ..., membership_id, my_role: "admin" }
 */
export async function createWorkspace(
  req: Request,
  res: Response,
  service: WorkspacesService,
): Promise<void> {
  const body        = CreateWorkspaceBodySchema.parse(req.body);
  const actorUserId = req.user.userId as UserId;

  const workspace = await service.create(actorUserId, body);
  res.status(201).json(workspace);
}

// ---------------------------------------------------------------------------
// GET /workspaces
// Auth: any authenticated user
// ---------------------------------------------------------------------------

/**
 * @openapi GET /api/v1/workspaces
 * Returns all active workspaces where the authenticated user has an active
 * membership, ordered oldest-first.
 *
 * @example
 * GET /api/v1/workspaces
 * → 200 { items: [{ id, slug, name, my_role, ... }] }
 */
export async function listWorkspaces(
  req: Request,
  res: Response,
  service: WorkspacesService,
): Promise<void> {
  const userId = req.user.userId as UserId;
  const items  = await service.listForUser(userId);
  res.status(200).json({ items });
}

// ---------------------------------------------------------------------------
// GET /workspaces/:workspaceId
// Auth: any active member of that workspace
// ---------------------------------------------------------------------------

/**
 * @openapi GET /api/v1/workspaces/{workspaceId}
 * Returns a single workspace.  Returns 404 when the workspace does not exist,
 * is deleted, or the caller is not an active member (prevents enumeration).
 *
 * @example
 * GET /api/v1/workspaces/a1b2c3d4-...
 * → 200 { id, slug, name, timezone, logo_url, my_role, ... }
 */
export async function getWorkspace(
  req: Request,
  res: Response,
  service: WorkspacesService,
): Promise<void> {
  const { workspaceId } = WorkspaceIdParamSchema.parse(req.params);
  const userId          = req.user.userId as UserId;

  const workspace = await service.getByIdForUser(workspaceId as WorkspaceId, userId);
  res.status(200).json(workspace);
}

// ---------------------------------------------------------------------------
// PATCH /workspaces/:workspaceId
// Auth: admin (RbacGuard enforced at route registration)
// ---------------------------------------------------------------------------

/**
 * @openapi PATCH /api/v1/workspaces/{workspaceId}
 * Partial update of workspace settings.  All fields optional.
 * Slug is immutable and cannot be changed.
 * Passing `industry_tag: null` clears the field.
 * Every change is recorded in the audit log.
 *
 * @example update name only
 * PATCH /api/v1/workspaces/a1b2c3d4-...
 * { "name": "Acme Platform Team" }
 *
 * @example clear industry tag + change timezone
 * PATCH /api/v1/workspaces/a1b2c3d4-...
 * { "industry_tag": null, "timezone": "Europe/London" }
 */
export async function updateWorkspace(
  req: Request,
  res: Response,
  service: WorkspacesService,
): Promise<void> {
  const { workspaceId } = WorkspaceIdParamSchema.parse(req.params);
  const body            = UpdateWorkspaceBodySchema.parse(req.body);
  const actorUserId     = req.user.userId as UserId;

  const updated = await service.update(workspaceId as WorkspaceId, actorUserId, body);
  res.status(200).json(updated);
}

// ---------------------------------------------------------------------------
// DELETE /workspaces/:workspaceId
// Auth: admin (RbacGuard)
// ---------------------------------------------------------------------------

/**
 * @openapi DELETE /api/v1/workspaces/{workspaceId}
 * Initiates workspace deletion.  Requires the admin to type the exact workspace
 * slug in `confirmationText` (PRD §11.1).
 * Returns 409 WORKSPACE_DELETE_SLUG_MISMATCH when the slug does not match.
 * Returns 409 CANNOT_DELETE_ACTIVE_SUBSCRIPTION when an active Stripe subscription exists.
 * Sets status='pending_delete' with a 7-day grace window before hard delete.
 *
 * @example
 * DELETE /api/v1/workspaces/a1b2c3d4-...
 * { "confirmationText": "acme-engineering" }
 * → 200 { id, slug, status: "pending_delete", delete_at, deleted_at, exportJobId }
 */
export async function deleteWorkspace(
  req: Request,
  res: Response,
  service: WorkspacesService,
): Promise<void> {
  const { workspaceId }    = WorkspaceIdParamSchema.parse(req.params);
  const { confirmationText } = DeleteWorkspaceBodySchema.parse(req.body);
  const actorUserId          = req.user.userId as UserId;

  const result = await service.delete(workspaceId as WorkspaceId, actorUserId, confirmationText);
  res.status(200).json(result);
}

// ---------------------------------------------------------------------------
// PATCH /workspaces/:workspaceId/flags
// Auth: admin (RbacGuard)
// ---------------------------------------------------------------------------

/**
 * @openapi PATCH /api/v1/workspaces/{workspaceId}/flags
 * Updates workspace feature flags.
 * All fields are optional (PATCH semantics).
 * One audit_log entry is written per changed flag with prior_value + new_value.
 *
 * @example enable pseudonymisation
 * PATCH /api/v1/workspaces/a1b2c3d4-.../flags
 * { "pseudonymiseNames": true }
 * → 200 { workspaceId, flags: { leaderboardEnabled, developerCardEnabled, pseudonymiseNames, updatedAt } }
 */
export async function patchWorkspaceFlags(
  req: Request,
  res: Response,
  service: WorkspacesService,
): Promise<void> {
  const { workspaceId } = WorkspaceIdParamSchema.parse(req.params);
  const body            = PatchWorkspaceFlagsBodySchema.parse(req.body);
  const actorUserId     = req.user.userId as UserId;

  const result = await service.updateFlags(workspaceId as WorkspaceId, actorUserId, body);
  res.status(200).json(result);
}

// ---------------------------------------------------------------------------
// POST /workspaces/:workspaceId/logo
// Auth: admin (RbacGuard)
// Content-Type: multipart/form-data  — field name: "logo"
// ---------------------------------------------------------------------------

/**
 * @openapi POST /api/v1/workspaces/{workspaceId}/logo
 * Uploads a new workspace logo.
 *
 * Accepted formats: JPEG, PNG, SVG, WEBP, GIF.
 * Maximum size: 2 MB.
 *
 * The old logo (if any) is deleted from object storage after the DB update
 * commits.  The framework multipart middleware (e.g. @fastify/multipart or
 * multer) must pre-parse the file into `req.file` before this handler runs.
 *
 * @example (multipart form — field "logo", PNG file ≤ 2MB)
 * POST /api/v1/workspaces/a1b2c3d4-.../logo
 * → 200 { id, slug, name, logo_url, updated_at }
 */
export async function uploadLogo(
  req: Request & { file?: { buffer: Buffer; mimetype: string; size: number } },
  res: Response,
  service: WorkspacesService,
): Promise<void> {
  const { workspaceId } = WorkspaceIdParamSchema.parse(req.params);
  const actorUserId     = req.user.userId as UserId;

  // Guard: multipart middleware must provide the file
  if (!req.file) {
    throw new AppError('VALIDATION_ERROR', { field: 'logo', message: 'No file provided.' });
  }

  // Validate MIME type and size at the controller boundary (Rules §8.3)
  if (!(LOGO_ALLOWED_MIME_TYPES as readonly string[]).includes(req.file.mimetype)) {
    throw new AppError('LOGO_FORMAT_INVALID', { provided: req.file.mimetype });
  }
  if (req.file.size > LOGO_MAX_BYTES) {
    throw new AppError('LOGO_SIZE_EXCEEDED', {
      sizeBytes: req.file.size,
      maxBytes:  LOGO_MAX_BYTES,
    });
  }

  const result = await service.uploadLogo(workspaceId as WorkspaceId, actorUserId, req.file);
  res.status(200).json(result);
}

// ---------------------------------------------------------------------------
// DELETE /workspaces/:workspaceId/logo
// Auth: admin (RbacGuard)
// ---------------------------------------------------------------------------

/**
 * @openapi DELETE /api/v1/workspaces/{workspaceId}/logo
 * Removes the workspace logo.  Idempotent — returns success even when no
 * logo was set.  Deletes the object-store file after the DB commit.
 *
 * @example
 * DELETE /api/v1/workspaces/a1b2c3d4-.../logo
 * → 200 { id, slug, name, logo_url: null, updated_at }
 */
export async function removeLogo(
  req: Request,
  res: Response,
  service: WorkspacesService,
): Promise<void> {
  const { workspaceId } = WorkspaceIdParamSchema.parse(req.params);
  const actorUserId     = req.user.userId as UserId;

  const result = await service.removeLogo(workspaceId as WorkspaceId, actorUserId);
  res.status(200).json(result);
}

// ---------------------------------------------------------------------------
// Global error handler (re-exported for framework registration)
// Identical to the one in invitations.controller.ts; framework registers once.
// ---------------------------------------------------------------------------

export function workspaceErrorHandler(
  err: unknown,
  req: Request,
  res: Response,
): void {
  const correlationId = (req.headers?.['x-correlation-id'] as string) ?? 'unknown';

  if (err instanceof AppError) {
    res.status(err.status).json(buildErrorEnvelope(err, correlationId));
    return;
  }

  if (err instanceof z.ZodError) {
    const appErr = new AppError('VALIDATION_ERROR', { issues: err.issues });
    res.status(400).json(buildErrorEnvelope(appErr, correlationId));
    return;
  }

  const appErr = new AppError('INTERNAL_ERROR');
  res.status(500).json(buildErrorEnvelope(appErr, correlationId));
}
