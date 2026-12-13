/**
 * Shared Request/Response types used by controllers across modules.
 * Extends Express's types with the fields the app's auth/workspace-context
 * middleware attaches before a request reaches a controller.
 *
 * This file was missing from the original module scaffolding — controllers
 * imported it as `../http/types.js` with no implementation present anywhere
 * in the repo. Restored here so modules can actually be mounted.
 */

import type {
  Request as ExpressRequest,
  Response as ExpressResponse,
} from 'express';
import type { MembershipId, Role, UserId, WorkspaceId } from '../types/branded.js';

export interface AuthenticatedUser {
  userId:    UserId;
  sessionId: string;
  id:        UserId;
}

export interface WorkspaceContext {
  id:                  WorkspaceId;
  timezone:            string;
  retention_months:    number;
  pseudonymise:        boolean;
  pseudonymise_names:  boolean;
}

export interface ActiveMembershipContext {
  id:           MembershipId;
  membershipId: MembershipId;
  userId:       UserId;
  user_id:      UserId;
  workspaceId:  WorkspaceId;
  role:         Role;
}

export interface AuthenticatedSession {
  userId:    UserId;
  sessionId: string;
  email:     string;
}

export interface Request extends ExpressRequest {
  user:             AuthenticatedUser;
  workspace:        WorkspaceContext;
  activeMembership: ActiveMembershipContext;
  session:          AuthenticatedSession;
  workspaceMembership: ActiveMembershipContext;
  membershipRole:   Role;
  membershipId:     MembershipId;
  userId:           UserId;
  viewer: {
    membershipId: MembershipId;
    userId:       UserId;
    role:          Role;
    workspaceId:   WorkspaceId;
  };
  correlationId:    string;
}

export type Response = ExpressResponse;

declare global {
  namespace Express {
    interface Request {
      user: AuthenticatedUser;
      workspace: WorkspaceContext;
      session: AuthenticatedSession;
      activeMembership: ActiveMembershipContext;
      workspaceMembership: ActiveMembershipContext;
      membershipRole: Role;
      membershipId: MembershipId;
      userId: UserId;
      viewer: {
        membershipId: MembershipId;
        userId: UserId;
        role: Role;
        workspaceId: WorkspaceId;
      };
      correlationId: string;
    }
  }
}
