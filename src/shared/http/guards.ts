import crypto from 'node:crypto';
import type { NextFunction } from 'express';
import { AppError } from '../errors/codes.js';
import type { MembershipsRepository } from '../../modules/memberships/memberships.repository.js';
import type { SessionsRepository } from '../../modules/auth/sessions.repository.js';
import type { Role, UserId, WorkspaceId } from '../types/branded.js';
import type { Request, Response } from './types.js';
import { SESSION_COOKIE } from '../../modules/auth/session.constants.js';

export function createAuthGuard(sessionsRepo: SessionsRepository) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    const cookieToken = req.cookies?.[SESSION_COOKIE] as string | undefined;
    const authHeader = req.headers.authorization;
    const bearerToken = authHeader?.startsWith('Bearer ') ? authHeader.slice(7) : undefined;
    const rawToken = cookieToken ?? bearerToken;

    if (!rawToken) {
      res.status(401).json({ error: { code: 'UNAUTHENTICATED', message: 'No session token provided.' } });
      return;
    }

    const tokenHash = crypto.createHash('sha256').update(rawToken).digest('hex');
    const session = await sessionsRepo.findActiveByTokenHash(tokenHash);

    if (!session) {
      res.status(401).json({ error: { code: 'UNAUTHENTICATED', message: 'Session invalid or expired.' } });
      return;
    }

    req.user = {
      id: session.user_id as UserId,
      userId: session.user_id as UserId,
      sessionId: session.id,
    };
    next();
  };
}

export function createWorkspaceGuard(membershipsRepo: MembershipsRepository) {
  return async (req: Request, _res: Response, next: NextFunction): Promise<void> => {
    const workspaceId = req.params.workspaceId;
    if (!workspaceId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(workspaceId)) {
      throw new AppError('VALIDATION_ERROR', { field: 'workspaceId', message: 'A valid workspace UUID is required.' });
    }

    const membership = await membershipsRepo.findActiveForUserAndWorkspace(
      req.user.userId,
      workspaceId as WorkspaceId,
    );
    if (!membership) throw new AppError('WORKSPACE_NOT_FOUND');

    const context = {
      id: membership.id,
      membershipId: membership.id,
      userId: membership.user_id,
      user_id: membership.user_id,
      workspaceId: membership.workspace_id,
      role: membership.role,
    };
    req.workspace = {
      id: membership.workspace_id,
      timezone: membership.timezone,
      retention_months: membership.retention_months,
      pseudonymise: membership.pseudonymise,
      pseudonymise_names: membership.pseudonymise_names,
    };
    req.activeMembership = context;
    req.workspaceMembership = context;
    req.membershipRole = membership.role;
    req.membershipId = membership.id;
    req.userId = membership.user_id;
    req.viewer = {
      membershipId: membership.id,
      userId: membership.user_id,
      role: membership.role,
      workspaceId: membership.workspace_id,
    };
    next();
  };
}

export function requireWorkspaceRole(...allowedRoles: Role[]) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    if (!req.workspaceMembership || !allowedRoles.includes(req.workspaceMembership.role)) {
      next(new AppError('FORBIDDEN_ROLE'));
      return;
    }
    next();
  };
}
