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
import type { UserId, WorkspaceId } from '../types/branded.js';

export interface AuthenticatedUser {
  userId:    UserId;
  sessionId: string;
}

export interface WorkspaceContext {
  id:       WorkspaceId;
  timezone: string;
}

export interface Request extends ExpressRequest {
  user:      AuthenticatedUser;
  workspace: WorkspaceContext;
}

export type Response = ExpressResponse;
