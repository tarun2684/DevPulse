/**
 * Integrations controller — route handlers for PRD Module 1.4.
 *
 * Route map (all under /api/v1):
 *   POST   /workspaces/:wsId/integrations/github/oauth/start   startGithubOAuth
 *   GET    /auth/github/callback                               githubCallback   (public)
 *   POST   /workspaces/:wsId/integrations/gitlab/oauth/start   startGitlabOAuth
 *   GET    /auth/gitlab/callback                               gitlabCallback   (public)
 *   POST   /workspaces/:wsId/integrations/gitlab/pat           connectGitlabPAT
 *   GET    /workspaces/:wsId/integrations                      listIntegrations
 *   GET    /integrations/:integrationId                        getIntegration
 *   POST   /integrations/:integrationId/reconnect              reconnect
 *   POST   /integrations/:integrationId/health-check           healthCheck
 *   DELETE /integrations/:integrationId                        disconnect
 *
 * Access control:
 *   Public (state-validated):   /auth/github/callback, /auth/gitlab/callback
 *   Authenticated + admin:      all mutating endpoints
 *   Authenticated + admin/mgr:  list and get
 *
 * No ConsentGuard — integration configuration is workspace-level.
 * Rules §11.1.3: PAT value is validated and stored; never logged or echoed.
 */

import { z }                             from 'zod';
import { AppError, buildErrorEnvelope }  from '../../shared/errors/codes.js';
import type { Request, Response }        from '../http/types.js';
import type { IntegrationsService }      from './integrations.service.js';
import type { IntegrationId }            from './integrations.repository.js';
import type { WorkspaceId, UserId }      from '../../shared/types/branded.js';
import {
  GithubOauthStartBodySchema,
  GitlabOauthStartBodySchema,
  GitlabPatBodySchema,
  OauthCallbackQuerySchema,
} from './integrations.schemas.js';

// ---------------------------------------------------------------------------
// Path param schemas
// ---------------------------------------------------------------------------

const WorkspaceIdParam    = z.object({ workspaceId:    z.string().uuid() });
const IntegrationIdParam  = z.object({ integrationId:  z.string().uuid() });

// ---------------------------------------------------------------------------
// POST /workspaces/:wsId/integrations/github/oauth/start
// Auth: admin
// ---------------------------------------------------------------------------

/**
 * @openapi POST /api/v1/workspaces/{workspaceId}/integrations/github/oauth/start
 * Generates a GitHub OAuth authorization URL.  The client redirects the
 * admin's browser to auth_url.  GitHub redirects back to /auth/github/callback.
 *
 * @example org-level
 * { "scope": "org", "account_name": "acme-corp" }
 *
 * @example personal
 * { "scope": "personal" }
 */
export async function startGithubOAuth(
  req: Request,
  res: Response,
  service: IntegrationsService,
): Promise<void> {
  const { workspaceId } = WorkspaceIdParam.parse(req.params);
  const body            = GithubOauthStartBodySchema.parse(req.body);
  const actorUserId     = req.user.userId as UserId;

  const result = await service.startGithubOAuth(workspaceId as WorkspaceId, actorUserId, body);
  res.status(200).json(result);
}

// ---------------------------------------------------------------------------
// GET /auth/github/callback  (PUBLIC — browser redirect from GitHub)
// ---------------------------------------------------------------------------

/**
 * @openapi GET /api/v1/auth/github/callback
 * GitHub OAuth callback.  Public endpoint — security comes from the state
 * parameter which is validated against the oauth_states table.
 * On success: redirects the browser to the frontend URL stored in the oauth_state.
 * On user-denied: redirects to frontend with error query param.
 */
export async function githubCallback(
  req: Request,
  res: Response,
  service: IntegrationsService,
): Promise<void> {
  const query = req.query as Record<string, string>;

  // User declined on GitHub → redirect with error
  if (query['error']) {
    const redirectBase = process.env['DEVPULSE_APP_URL'] ?? 'http://localhost:3000';
    const errorUrl     = `${redirectBase}/settings/integrations?error=${encodeURIComponent(query['error'] ?? 'access_denied')}`;
    res.redirect(302, errorUrl);
    return;
  }

  const { code, state } = OauthCallbackQuerySchema.parse(query);
  const redirectUrl     = await service.handleGithubCallback(code, state);

  res.redirect(302, `${redirectUrl}?platform=github&status=connected`);
}

// ---------------------------------------------------------------------------
// POST /workspaces/:wsId/integrations/gitlab/oauth/start
// Auth: admin
// ---------------------------------------------------------------------------

/**
 * @openapi POST /api/v1/workspaces/{workspaceId}/integrations/gitlab/oauth/start
 * Generates a GitLab OAuth authorization URL.
 *
 * @example group-level
 * { "scope": "group", "account_name": "acme/platform-team" }
 */
export async function startGitlabOAuth(
  req: Request,
  res: Response,
  service: IntegrationsService,
): Promise<void> {
  const { workspaceId } = WorkspaceIdParam.parse(req.params);
  const body            = GitlabOauthStartBodySchema.parse(req.body);
  const actorUserId     = req.user.userId as UserId;

  const result = await service.startGitlabOAuth(workspaceId as WorkspaceId, actorUserId, body);
  res.status(200).json(result);
}

// ---------------------------------------------------------------------------
// GET /auth/gitlab/callback  (PUBLIC)
// ---------------------------------------------------------------------------

/**
 * @openapi GET /api/v1/auth/gitlab/callback
 * GitLab OAuth callback.  Same semantics as the GitHub callback.
 */
export async function gitlabCallback(
  req: Request,
  res: Response,
  service: IntegrationsService,
): Promise<void> {
  const query = req.query as Record<string, string>;

  if (query['error']) {
    const redirectBase = process.env['DEVPULSE_APP_URL'] ?? 'http://localhost:3000';
    res.redirect(302, `${redirectBase}/settings/integrations?error=${encodeURIComponent(query['error'] ?? 'access_denied')}`);
    return;
  }

  const { code, state } = OauthCallbackQuerySchema.parse(query);
  const redirectUrl     = await service.handleGitlabCallback(code, state);

  res.redirect(302, `${redirectUrl}?platform=gitlab&status=connected`);
}

// ---------------------------------------------------------------------------
// POST /workspaces/:wsId/integrations/gitlab/pat
// Auth: admin
// ---------------------------------------------------------------------------

/**
 * @openapi POST /api/v1/workspaces/{workspaceId}/integrations/gitlab/pat
 * Connects GitLab via a Personal Access Token.
 * The PAT is validated against the GitLab API before being stored in the
 * secrets vault.  The raw PAT is never echoed back in responses or logs
 * (Rules §11.1.3).
 *
 * @example group-level
 * { "pat": "glpat-xxxx", "scope": "group", "account_name": "acme/platform-team" }
 *
 * @example personal
 * { "pat": "glpat-xxxx", "scope": "personal" }
 */
export async function connectGitlabPAT(
  req: Request,
  res: Response,
  service: IntegrationsService,
): Promise<void> {
  const { workspaceId } = WorkspaceIdParam.parse(req.params);
  const body            = GitlabPatBodySchema.parse(req.body);
  const actorUserId     = req.user.userId as UserId;

  const result = await service.connectGitlabPAT(workspaceId as WorkspaceId, actorUserId, body);
  res.status(201).json(result);
}

// ---------------------------------------------------------------------------
// GET /workspaces/:wsId/integrations
// Auth: admin, manager
// ---------------------------------------------------------------------------

/**
 * @openapi GET /api/v1/workspaces/{workspaceId}/integrations
 * Lists all integrations for a workspace (including disconnected ones so
 * the UI can show history and offer reconnect).
 */
export async function listIntegrations(
  req: Request,
  res: Response,
  service: IntegrationsService,
): Promise<void> {
  const { workspaceId } = WorkspaceIdParam.parse(req.params);
  const items           = await service.listForWorkspace(workspaceId as WorkspaceId);
  res.status(200).json({ items });
}

// ---------------------------------------------------------------------------
// GET /integrations/:integrationId
// Auth: admin, manager
// ---------------------------------------------------------------------------

/**
 * @openapi GET /api/v1/integrations/{integrationId}
 * Returns a single integration.  Returns 404 if the caller is not an admin
 * or manager in the integration's workspace (to prevent enumeration).
 */
export async function getIntegration(
  req: Request,
  res: Response,
  service: IntegrationsService,
): Promise<void> {
  const { integrationId } = IntegrationIdParam.parse(req.params);
  const workspaceId       = req.activeMembership.workspaceId as WorkspaceId;

  const result = await service.getById(integrationId as IntegrationId, workspaceId);
  res.status(200).json(result);
}

// ---------------------------------------------------------------------------
// POST /integrations/:integrationId/reconnect
// Auth: admin
// ---------------------------------------------------------------------------

/**
 * @openapi POST /api/v1/integrations/{integrationId}/reconnect
 * Starts a re-authentication OAuth flow for an existing integration.
 * Returns a new auth_url.  The callback handler sees the integration_id in
 * the oauth_state and rotates the vault secret instead of creating a new row.
 * Not available for PAT integrations — submit a new PAT via the PAT endpoint.
 */
export async function reconnect(
  req: Request,
  res: Response,
  service: IntegrationsService,
): Promise<void> {
  const { integrationId } = IntegrationIdParam.parse(req.params);
  const workspaceId       = req.activeMembership.workspaceId as WorkspaceId;
  const actorUserId       = req.user.userId as UserId;

  const result = await service.startReconnect(
    integrationId as IntegrationId,
    workspaceId,
    actorUserId,
  );
  res.status(200).json(result);
}

// ---------------------------------------------------------------------------
// POST /integrations/:integrationId/health-check
// Auth: admin
// ---------------------------------------------------------------------------

/**
 * @openapi POST /api/v1/integrations/{integrationId}/health-check
 * Triggers a manual health check against the platform API.
 * Returns the updated integration with the refreshed health badge.
 */
export async function healthCheck(
  req: Request,
  res: Response,
  service: IntegrationsService,
): Promise<void> {
  const { integrationId } = IntegrationIdParam.parse(req.params);
  const workspaceId       = req.activeMembership.workspaceId as WorkspaceId;
  const actorUserId       = req.user.userId as UserId;

  const result = await service.checkHealth(
    integrationId as IntegrationId,
    workspaceId,
    actorUserId,
  );
  res.status(200).json(result);
}

// ---------------------------------------------------------------------------
// DELETE /integrations/:integrationId
// Auth: admin
// ---------------------------------------------------------------------------

/**
 * @openapi DELETE /api/v1/integrations/{integrationId}
 * Disconnects the integration.  Historical repository data is retained
 * (PRD §1.4 "disconnect without data loss").
 * Returns 410 if already disconnected.
 */
export async function disconnect(
  req: Request,
  res: Response,
  service: IntegrationsService,
): Promise<void> {
  const { integrationId } = IntegrationIdParam.parse(req.params);
  const workspaceId       = req.activeMembership.workspaceId as WorkspaceId;
  const actorUserId       = req.user.userId as UserId;

  const result = await service.disconnect(
    integrationId as IntegrationId,
    workspaceId,
    actorUserId,
  );
  res.status(200).json(result);
}

// ---------------------------------------------------------------------------
// Global error handler
// ---------------------------------------------------------------------------

export function integrationsErrorHandler(err: unknown, req: Request, res: Response): void {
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
  res.status(500).json(buildErrorEnvelope(new AppError('INTERNAL_ERROR'), correlationId));
}
