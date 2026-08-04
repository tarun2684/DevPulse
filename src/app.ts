/**
 * Local dev bootstrap. Wires a real Postgres pool + the auth module
 * (register/login/logout/me) into an Express app so it can actually be run
 * and hit with curl/Postman.
 *
 * NOT used by the test suite — vitest exercises services/repositories
 * against in-memory fakes (see tests/**). This file only matters for
 * `npm run dev`.
 *
 * Only the auth module is wired so far. Other modules (workspaces,
 * dashboard, ...) have real services/repositories/controllers already —
 * wiring them in here is mechanical, following the exact same pattern:
 *   1. construct repositories with `pgClient`
 *   2. construct the service with its repositories + `withTransaction`
 *      (+ any queues/vaults it needs — check the constructor)
 *   3. mount its controller's exported handler functions on a Router,
 *      binding `service` as the extra argument
 * See README.dev.md for the concrete next-module walkthrough.
 */

import { config as loadEnv } from 'dotenv';
loadEnv({ path: '.env.local' });

import crypto from 'node:crypto';
import express, { Router } from 'express';
import cookieParser from 'cookie-parser';

import { createPool, poolAsDatabaseClient, makeWithTransaction } from './shared/db/pg-client.js';
import { logger } from './shared/logger.js';
import type { Request, Response } from './shared/http/types.js';
import type { UserId } from './shared/types/branded.js';

import { AuthService } from './modules/auth/auth.service.js';
import { UsersRepository } from './modules/auth/users.repository.js';
import { SessionsRepository } from './modules/auth/sessions.repository.js';
import { AuditRepository } from './modules/audit/audit.repository.js';
import {
  register,
  login,
  logout,
  getMe,
  updateProfile,
  changePassword,
  ssoGoogleStart,
  ssoGoogleCallback,
  authErrorHandler,
} from './modules/auth/auth.controller.js';

const PORT = Number(process.env.PORT ?? 3000);
const DATABASE_URL = process.env.DATABASE_URL;

if (!DATABASE_URL) {
  throw new Error('DATABASE_URL is not set — copy .env.example to .env.local and fill it in.');
}

// ---------------------------------------------------------------------------
// Infra
// ---------------------------------------------------------------------------

const pool = createPool(DATABASE_URL);
const db = poolAsDatabaseClient(pool);
const withTransaction = makeWithTransaction(pool);

// ---------------------------------------------------------------------------
// Auth module wiring
// ---------------------------------------------------------------------------

const usersRepo = new UsersRepository(db);
const sessionsRepo = new SessionsRepository(db);
const auditRepo = new AuditRepository(db);

const authService = new AuthService(usersRepo, sessionsRepo, auditRepo, withTransaction);

const SESSION_COOKIE = 'devpulse_session';

/**
 * Minimal dev auth middleware: resolves the session cookie/Bearer token to
 * req.user. Mirrors the AuthGuard described in auth.controller.ts's doc
 * comments (not implemented as a standalone module yet anywhere in the repo).
 */
async function authGuard(req: Request, res: Response, next: () => void): Promise<void> {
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

  req.user = { userId: session.user_id as UserId, sessionId: session.id };
  next();
}

function asyncRoute(
  handler: (req: Request, res: Response, next: () => void) => Promise<void>,
) {
  return (req: express.Request, res: express.Response, next: express.NextFunction) => {
    handler(req as unknown as Request, res as unknown as Response, next).catch(next);
  };
}

const authRouter = Router();
authRouter.post('/auth/register', asyncRoute((req, res) => register(req, res, authService)));
authRouter.post('/auth/login', asyncRoute((req, res) => login(req, res, authService)));
authRouter.get('/auth/sso/google/start', asyncRoute((req, res) => ssoGoogleStart(req, res)));
authRouter.get('/auth/sso/google/callback', asyncRoute((req, res) => ssoGoogleCallback(req, res)));
authRouter.post('/auth/logout', asyncRoute(authGuard), asyncRoute((req, res) => logout(req, res, authService)));
authRouter.get('/auth/me', asyncRoute(authGuard), asyncRoute((req, res) => getMe(req, res, authService)));
authRouter.patch('/users/me', asyncRoute(authGuard), asyncRoute((req, res) => updateProfile(req, res, authService)));
authRouter.patch('/users/me/password', asyncRoute(authGuard), asyncRoute((req, res) => changePassword(req, res, authService)));

// ---------------------------------------------------------------------------
// App
// ---------------------------------------------------------------------------

const app = express();
app.use(express.json());
app.use(cookieParser());

app.get('/health', (_req, res) => res.status(200).json({ status: 'ok' }));
app.use('/api/v1', authRouter);

app.use((err: unknown, req: express.Request, res: express.Response, _next: express.NextFunction) => {
  authErrorHandler(err, req as unknown as Request, res as unknown as Response);
});

app.listen(PORT, () => {
  logger.info({ port: PORT }, `DevPulse dev server listening on http://localhost:${PORT}`);
});
