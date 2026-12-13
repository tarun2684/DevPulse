/**
 * Local dev bootstrap. Wires PostgreSQL, Redis, auth, the selected MVP APIs,
 * local storage/mail adapters, and the workspace hard-delete worker.
 *
 * NOT used by the test suite — vitest exercises services/repositories
 * against in-memory fakes (see tests/**). This file only matters for
 * `npm run dev`.
 *
 * Remaining feature modules and workers are documented in README.dev.md.
 */

import { config as loadEnv } from 'dotenv';
loadEnv({ path: '.env.local' });

import express, { Router } from 'express';
import cookieParser from 'cookie-parser';
import { Queue, Worker } from 'bullmq';
import { Redis } from 'ioredis';
import type { RedisOptions } from 'ioredis';

import { metricsMiddleware } from './metrics.js';
import { createPool, poolAsDatabaseClient, makeWithTransaction } from './shared/db/pg-client.js';
import { logger } from './shared/logger.js';
import { parseRuntimeConfig } from './shared/config/env.js';
import type { Request, Response } from './shared/http/types.js';

import { AuthService } from './modules/auth/auth.service.js';
import { UsersRepository } from './modules/auth/users.repository.js';
import { SessionsRepository } from './modules/auth/sessions.repository.js';
import { AuditRepository } from './modules/audit/audit.repository.js';
import { BillingRepository } from './modules/billing/billing.repository.js';
import { ConsentRepository } from './modules/consent/consent.repository.js';
import { ConsentService } from './modules/consent/consent.service.js';
import { InvitationsRepository } from './modules/invitations/invitations.repository.js';
import { InvitationsService } from './modules/invitations/invitations.service.js';
import {
  createInvitations,
  listInvitations,
  acceptInvitation,
  revokeInvitation,
  resendInvitation,
} from './modules/invitations/invitations.controller.js';
import { getConsent, updateConsent } from './modules/invitations/invitations.controller.js';
import { MembershipsRepository } from './modules/memberships/memberships.repository.js';
import { ProjectsRepository } from './modules/projects/projects.repository.js';
import { ProjectMembersRepository } from './modules/projects/project-members.repository.js';
import { ProjectReposRepository } from './modules/projects/project-repos.repository.js';
import { ProjectsService } from './modules/projects/projects.service.js';
import {
  createProject,
  listProjects,
  getProject,
  updateProject,
  archiveProject,
  restoreProject,
  addMember as addProjectMember,
  removeMember as removeProjectMember,
  listMembers as listProjectMembers,
  addRepository,
  removeRepository,
  listRepositories,
} from './modules/projects/projects.controller.js';
import { MembersService } from './modules/members/members.service.js';
import { GitIdentitiesRepository } from './modules/members/git-identities.repository.js';
import {
  addGitIdentity,
  listGitIdentities,
  removeGitIdentity,
} from './modules/members/members.controller.js';
import { MembersManagementRepository } from './modules/members/members-management.repository.js';
import { MembersManagementService } from './modules/members/members-management.service.js';
import {
  listMembers as listManagedMembers,
  getMember,
  patchMember,
  removeMember as removeManagedMember,
  reinviteMember,
  transferAdmin,
  logLeave,
  listLeave,
  deleteLeave,
} from './modules/members/members-management.controller.js';
import { ConsentMgmtRepository } from './modules/consent/consent-mgmt.repository.js';
import { ConsentMgmtService } from './modules/consent/consent-mgmt.service.js';
import {
  listConsentStates,
  resendConsentInvitation,
  getConsentAudit,
} from './modules/consent/consent-mgmt.controller.js';
import { TeamKpisRepository } from './modules/dashboard/team-kpis.repository.js';
import { TeamKpisService } from './modules/dashboard/team-kpis.service.js';
import { TeamKpisController } from './modules/dashboard/team-kpis.controller.js';
import { MockProvider } from './modules/ai/providers/mock.provider.js';
import { WorkspacesRepository } from './modules/workspaces/workspaces.repository.js';
import { WorkspacesService } from './modules/workspaces/workspaces.service.js';
import {
  WORKSPACES_QUEUE_NAME,
  WORKSPACES_WORKER_OPTIONS,
  makeHardDeleteProcessor,
  registerHardDeleteJob,
} from './modules/workspaces/workspaces.worker.js';
import {
  createWorkspace,
  getWorkspace,
  listWorkspaces,
  patchWorkspaceFlags,
  updateWorkspace,
} from './modules/workspaces/workspaces.controller.js';
import type { StorageService } from './modules/workspaces/workspaces.service.js';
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
import { createAuthGuard, createWorkspaceGuard, requireWorkspaceRole } from './shared/http/guards.js';
import { LocalWorkspaceStorage } from './shared/storage/local-workspace-storage.js';
import { LocalDevMailer } from './shared/email/local-dev-mailer.js';
import { verifyPassword } from './shared/utils/password.js';
import { hashInvitationToken } from './shared/utils/invitation-token.js';
import { resolve } from 'node:path';

const config = parseRuntimeConfig();

// ---------------------------------------------------------------------------
// Infra
// ---------------------------------------------------------------------------

const pool = createPool(config.databaseUrl);
const db = poolAsDatabaseClient(pool);
const withTransaction = makeWithTransaction(pool);
const redisClient = new Redis(config.redisUrl, { maxRetriesPerRequest: null });
redisClient.on('error', (error: Error) => logger.error({ error }, 'DevPulse Redis client error'));

export const redisUrlObj = new URL(config.redisUrl);
const redisEndpoint = redisUrlObj;

const redisConnection: RedisOptions = {
  host: redisEndpoint.hostname,
  port: Number(redisEndpoint.port || 6379),
  maxRetriesPerRequest: null,
  ...(redisEndpoint.username ? { username: decodeURIComponent(redisEndpoint.username) } : {}),
  ...(redisEndpoint.password ? { password: decodeURIComponent(redisEndpoint.password) } : {}),
  ...(redisEndpoint.pathname.length > 1 ? { db: Number(redisEndpoint.pathname.slice(1)) } : {}),
  ...(redisEndpoint.protocol === 'rediss:' ? { tls: {} } : {}),
};

// ---------------------------------------------------------------------------
// Auth module wiring
// ---------------------------------------------------------------------------

const usersRepo = new UsersRepository(db);
const sessionsRepo = new SessionsRepository(db);
const auditRepo = new AuditRepository(db);

const authService = new AuthService(usersRepo, sessionsRepo, auditRepo, withTransaction);

const authGuard = createAuthGuard(sessionsRepo);
const membershipsRepo = new MembershipsRepository(db);
const workspacesRepo = new WorkspacesRepository(db);
const workspaceGuard = createWorkspaceGuard(membershipsRepo);
const consentRepo = new ConsentRepository(db);
const consentService = new ConsentService(consentRepo, membershipsRepo, auditRepo, withTransaction);
const localDevMailer = new LocalDevMailer(
  resolve(process.env['DEVPULSE_DEV_MAIL_DIR'] ?? '.dev-mail'),
);
const invitationTokenHasher = { hash: async (raw: string) => hashInvitationToken(raw) };
const workspacesQueue = new Queue(WORKSPACES_QUEUE_NAME, { connection: redisConnection });
const exportQueue = new Queue('exports', { connection: redisConnection });
const localWorkspaceStorage = new LocalWorkspaceStorage(
  resolve(process.cwd(), '.dev-storage'),
  config.appUrl,
);
const storageService: StorageService = localWorkspaceStorage;
const workspacesService = new WorkspacesService(
  workspacesRepo,
  membershipsRepo,
  consentRepo,
  auditRepo,
  storageService,
  exportQueue,
  withTransaction,
  new BillingRepository(db),
);

const projectsService = new ProjectsService(
  new ProjectsRepository(db),
  new ProjectMembersRepository(db),
  new ProjectReposRepository(db),
  auditRepo,
  withTransaction,
);
const membersService = new MembersService(
  membershipsRepo,
  new GitIdentitiesRepository(db),
  auditRepo,
  withTransaction,
);
const membersManagementService = new MembersManagementService(
  new MembersManagementRepository(db),
  membershipsRepo,
  auditRepo,
  {
    async verifyPassword(userId, plainPassword) {
      const user = await usersRepo.findAuthById(userId);
      return user?.password_hash
        ? verifyPassword(user.password_hash, plainPassword)
        : false;
    },
  },
  localDevMailer,
  invitationTokenHasher,
  withTransaction,
);
const consentMgmtService = new ConsentMgmtService(
  new ConsentMgmtRepository(db),
  consentRepo,
  membershipsRepo,
  auditRepo,
  invitationTokenHasher,
  localDevMailer,
  withTransaction,
);
const invitationsService = new InvitationsService(
  new InvitationsRepository(db),
  membershipsRepo,
  consentService,
  auditRepo,
  usersRepo,
  sessionsRepo,
  withTransaction,
  localDevMailer,
);
const teamKpisController = new TeamKpisController(
  new TeamKpisService({
    repo: new TeamKpisRepository(pool),
    redis: redisClient,
    llm: new MockProvider(),
  }),
);

function asyncRoute(
  handler: (req: Request, res: Response, next: express.NextFunction) => Promise<void>,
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

const workspacesRouter = Router();
workspacesRouter.use('/workspaces', asyncRoute(authGuard));
workspacesRouter.post('/workspaces', asyncRoute((req, res) => createWorkspace(req, res, workspacesService)));
workspacesRouter.get('/workspaces', asyncRoute((req, res) => listWorkspaces(req, res, workspacesService)));
workspacesRouter.get(
  '/workspaces/:workspaceId',
  asyncRoute(workspaceGuard),
  asyncRoute((req, res) => getWorkspace(req, res, workspacesService)),
);
workspacesRouter.patch(
  '/workspaces/:workspaceId',
  asyncRoute(workspaceGuard),
  requireWorkspaceRole('admin'),
  asyncRoute((req, res) => updateWorkspace(req, res, workspacesService)),
);
workspacesRouter.patch(
  '/workspaces/:workspaceId/flags',
  asyncRoute(workspaceGuard),
  requireWorkspaceRole('admin'),
  asyncRoute((req, res) => patchWorkspaceFlags(req, res, workspacesService)),
);

const projectsRouter = Router();
projectsRouter.use('/workspaces/:workspaceId', asyncRoute(authGuard), asyncRoute(workspaceGuard));
projectsRouter.post(
  '/workspaces/:workspaceId/projects',
  requireWorkspaceRole('admin'),
  asyncRoute((req, res) => createProject(req, res, projectsService)),
);
projectsRouter.get(
  '/workspaces/:workspaceId/projects',
  requireWorkspaceRole('admin', 'manager'),
  asyncRoute((req, res) => listProjects(req, res, projectsService)),
);
projectsRouter.get(
  '/workspaces/:workspaceId/projects/:projectId',
  requireWorkspaceRole('admin', 'manager'),
  asyncRoute((req, res) => getProject(req, res, projectsService)),
);
projectsRouter.patch(
  '/workspaces/:workspaceId/projects/:projectId',
  requireWorkspaceRole('admin'),
  asyncRoute((req, res) => updateProject(req, res, projectsService)),
);
projectsRouter.post(
  '/workspaces/:workspaceId/projects/:projectId/archive',
  requireWorkspaceRole('admin'),
  asyncRoute((req, res) => archiveProject(req, res, projectsService)),
);
projectsRouter.post(
  '/workspaces/:workspaceId/projects/:projectId/restore',
  requireWorkspaceRole('admin'),
  asyncRoute((req, res) => restoreProject(req, res, projectsService)),
);
projectsRouter.post(
  '/workspaces/:workspaceId/projects/:projectId/members',
  requireWorkspaceRole('admin'),
  asyncRoute((req, res) => addProjectMember(req, res, projectsService)),
);
projectsRouter.delete(
  '/workspaces/:workspaceId/projects/:projectId/members/:membershipId',
  requireWorkspaceRole('admin'),
  asyncRoute((req, res) => removeProjectMember(req, res, projectsService)),
);
projectsRouter.get(
  '/workspaces/:workspaceId/projects/:projectId/members',
  requireWorkspaceRole('admin', 'manager'),
  asyncRoute((req, res) => listProjectMembers(req, res, projectsService, false)),
);
projectsRouter.post(
  '/workspaces/:workspaceId/projects/:projectId/repositories',
  requireWorkspaceRole('admin'),
  asyncRoute((req, res) => addRepository(req, res, projectsService)),
);
projectsRouter.delete(
  '/workspaces/:workspaceId/projects/:projectId/repositories/:repositoryId',
  requireWorkspaceRole('admin'),
  asyncRoute((req, res) => removeRepository(req, res, projectsService)),
);
projectsRouter.get(
  '/workspaces/:workspaceId/projects/:projectId/repositories',
  requireWorkspaceRole('admin', 'manager'),
  asyncRoute((req, res) => listRepositories(req, res, projectsService)),
);

const membersRouter = Router();
membersRouter.use('/workspaces/:workspaceId', asyncRoute(authGuard), asyncRoute(workspaceGuard));
membersRouter.get(
  '/workspaces/:workspaceId/members',
  requireWorkspaceRole('admin'),
  asyncRoute((req, res) => listManagedMembers(req, res, membersManagementService)),
);
membersRouter.get(
  '/workspaces/:workspaceId/memberships/:membershipId',
  requireWorkspaceRole('admin'),
  asyncRoute((req, res) => getMember(req, res, membersManagementService)),
);
membersRouter.patch(
  '/workspaces/:workspaceId/memberships/:membershipId',
  requireWorkspaceRole('admin'),
  asyncRoute((req, res) => patchMember(req, res, membersManagementService)),
);
membersRouter.delete(
  '/workspaces/:workspaceId/memberships/:membershipId',
  requireWorkspaceRole('admin'),
  asyncRoute((req, res) => removeManagedMember(req, res, membersManagementService)),
);
membersRouter.post(
  '/workspaces/:workspaceId/memberships/:membershipId/reinvite',
  requireWorkspaceRole('admin'),
  asyncRoute((req, res) => reinviteMember(req, res, membersManagementService)),
);
membersRouter.post(
  '/workspaces/:workspaceId/transfer-admin',
  requireWorkspaceRole('admin'),
  asyncRoute((req, res) => transferAdmin(req, res, membersManagementService)),
);
membersRouter.post(
  '/workspaces/:workspaceId/memberships/:membershipId/leave',
  asyncRoute((req, res) => logLeave(req, res, membersManagementService)),
);
membersRouter.get(
  '/workspaces/:workspaceId/memberships/:membershipId/leave',
  asyncRoute((req, res) => listLeave(req, res, membersManagementService)),
);
membersRouter.delete(
  '/workspaces/:workspaceId/leave/:leaveId',
  asyncRoute((req, res) => deleteLeave(req, res, membersManagementService)),
);
membersRouter.post(
  '/workspaces/:workspaceId/memberships/:membershipId/git-identities',
  requireWorkspaceRole('admin'),
  asyncRoute((req, res) => addGitIdentity(req, res, membersService)),
);
membersRouter.get(
  '/workspaces/:workspaceId/memberships/:membershipId/git-identities',
  requireWorkspaceRole('admin'),
  asyncRoute((req, res) => listGitIdentities(req, res, membersService)),
);
membersRouter.delete(
  '/workspaces/:workspaceId/git-identities/:gitIdentityId',
  requireWorkspaceRole('admin'),
  asyncRoute((req, res) => removeGitIdentity(req, res, membersService)),
);

const consentRouter = Router();
consentRouter.use('/workspaces/:workspaceId', asyncRoute(authGuard), asyncRoute(workspaceGuard));
consentRouter.get(
  '/workspaces/:workspaceId/consent-states',
  requireWorkspaceRole('admin'),
  asyncRoute((req, res) => listConsentStates(req, res, consentMgmtService)),
);
consentRouter.post(
  '/workspaces/:workspaceId/memberships/:membershipId/resend-consent-invitation',
  requireWorkspaceRole('admin'),
  asyncRoute((req, res) => resendConsentInvitation(req, res, consentMgmtService)),
);
consentRouter.get(
  '/workspaces/:workspaceId/memberships/:membershipId/consent-audit',
  asyncRoute((req, res) => getConsentAudit(req, res, consentMgmtService)),
);
consentRouter.get(
  '/workspaces/:workspaceId/memberships/:membershipId/consent',
  requireWorkspaceRole('admin', 'developer'),
  asyncRoute((req, res) => getConsent(req, res, consentService)),
);
consentRouter.patch(
  '/workspaces/:workspaceId/memberships/:membershipId/consent',
  asyncRoute((req, res) => updateConsent(req, res, consentService)),
);

const invitationsRouter = Router();
invitationsRouter.post(
  '/workspaces/:workspaceId/invitations',
  asyncRoute(authGuard),
  asyncRoute(workspaceGuard),
  requireWorkspaceRole('admin'),
  asyncRoute((req, res) => createInvitations(req, res, invitationsService)),
);
invitationsRouter.get(
  '/workspaces/:workspaceId/invitations',
  asyncRoute(authGuard),
  asyncRoute(workspaceGuard),
  requireWorkspaceRole('admin'),
  asyncRoute((req, res) => listInvitations(req, res, invitationsService)),
);
invitationsRouter.delete(
  '/workspaces/:workspaceId/invitations/:invitationId',
  asyncRoute(authGuard),
  asyncRoute(workspaceGuard),
  requireWorkspaceRole('admin'),
  asyncRoute((req, res) => revokeInvitation(req, res, invitationsService)),
);
invitationsRouter.post(
  '/workspaces/:workspaceId/invitations/:invitationId/resend',
  asyncRoute(authGuard),
  asyncRoute(workspaceGuard),
  requireWorkspaceRole('admin'),
  asyncRoute((req, res) => resendInvitation(req, res, invitationsService)),
);
invitationsRouter.post(
  '/invitations/:token/accept',
  asyncRoute((req, res) => acceptInvitation(req, res, invitationsService)),
);

const dashboardRouter = Router();
dashboardRouter.use('/workspaces/:workspaceId', asyncRoute(authGuard), asyncRoute(workspaceGuard));
dashboardRouter.get(
  '/workspaces/:workspaceId/dashboard/team',
  requireWorkspaceRole('admin', 'manager'),
  teamKpisController.getTeamKpis,
);
dashboardRouter.get(
  '/workspaces/:workspaceId/dashboard/team/today-pulse',
  requireWorkspaceRole('admin', 'manager'),
  teamKpisController.getTodayPulse,
);

export const app = express();
app.set('trust proxy', config.trustedProxyHops);
app.use((req, res, next) => {
  const origin = req.headers.origin;
  if (origin && config.corsAllowedOrigins.includes(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Credentials', 'true');
    res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type, X-Correlation-ID');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, DELETE, OPTIONS');
  }
  if (req.method === 'OPTIONS') {
    res.sendStatus(origin && config.corsAllowedOrigins.includes(origin) ? 204 : 403);
    return;
  }
  next();
});
app.use(express.json());
app.use(cookieParser());
app.use(metricsMiddleware);
app.use('/local-storage', express.static(localWorkspaceStorage.rootDirectory, {
  dotfiles: 'deny',
  index: false,
}));

app.get('/health', (_req, res) => res.status(200).json({ status: 'ok' }));
app.get('/ready', (_req, res) => {
  if (!workspacesWorker.isRunning()) {
    res.status(503).json({ status: 'not_ready', checks: { worker: 'down' } });
    return;
  }

  Promise.all([
    pool.query('SELECT 1'),
    redisClient.ping(),
    workspacesQueue.getJobCounts(),
  ]).then(() => {
    res.status(200).json({ status: 'ready', checks: { database: 'up', redis: 'up', worker: 'up' } });
  }).catch((error: unknown) => {
    logger.error({ error }, 'DevPulse readiness check failed');
    res.status(503).json({ status: 'not_ready', checks: { database: 'unknown', redis: 'unknown' } });
  });
});
app.use('/api/v1', authRouter);
app.use('/api/v1', workspacesRouter);
app.use('/api/v1', projectsRouter);
app.use('/api/v1', membersRouter);
app.use('/api/v1', consentRouter);
app.use('/api/v1', invitationsRouter);
app.use('/api/v1', dashboardRouter);

app.use((err: unknown, req: express.Request, res: express.Response, _next: express.NextFunction) => {
  authErrorHandler(err, req as unknown as Request, res as unknown as Response);
});

await registerHardDeleteJob(workspacesQueue);
const workspacesWorker = new Worker(
  WORKSPACES_QUEUE_NAME,
  makeHardDeleteProcessor(workspacesRepo),
  { connection: redisConnection, ...WORKSPACES_WORKER_OPTIONS },
);
workspacesWorker.on('completed', (job) => {
  logger.info({ jobId: job.id, jobName: job.name }, 'BullMQ job completed');
});
workspacesWorker.on('failed', (job, error) => {
  logger.error({ jobId: job?.id, jobName: job?.name, error }, 'BullMQ job failed');
});
workspacesWorker.on('error', (error) => {
  logger.error({ error }, 'BullMQ worker error');
});

const server = app.listen(config.port, () => {
  logger.info({ port: config.port }, `DevPulse dev server listening on http://localhost:${config.port}`);
});

async function shutdown(signal: string): Promise<void> {
  logger.info({ signal }, 'Shutting down DevPulse');
  await new Promise<void>((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
  });
  await workspacesWorker.close();
  await workspacesQueue.close();
  await exportQueue.close();
  await redisClient.quit();
  await pool.end();
}

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    void shutdown(signal).catch((error: unknown) => {
      logger.error({ error, signal }, 'DevPulse shutdown failed');
      process.exitCode = 1;
    });
  });
}
