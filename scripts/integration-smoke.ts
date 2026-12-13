import crypto from 'node:crypto';
import { createServer } from 'node:net';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { config as loadEnv } from 'dotenv';
import { parseRuntimeConfig } from '../src/shared/config/env.js';

loadEnv({ path: '.env.local' });

async function findAvailablePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });

  const address = server.address();
  if (!address || typeof address === 'string') {
    server.close();
    throw new Error('Could not determine an available local port.');
  }

  await new Promise<void>((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
  });
  return address.port;
}

async function waitForReadiness(
  baseUrl: string,
  child: ReturnType<typeof spawn>,
): Promise<void> {
  const deadline = Date.now() + 30_000;
  let lastError: unknown;

  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`Dev server exited before becoming ready (code ${child.exitCode}).`);
    }

    try {
      const response = await fetch(`${baseUrl}/ready`);
      if (response.ok) return;
      lastError = new Error(`Readiness endpoint returned HTTP ${response.status}.`);
    } catch (error) {
      lastError = error;
    }
    await new Promise((resolve) => setTimeout(resolve, 300));
  }

  throw new Error('Dev server readiness checks did not pass within 30 seconds.', { cause: lastError });
}

async function main(): Promise<void> {
  const config = parseRuntimeConfig();
  const port = await findAvailablePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const mailOutboxDirectory = await mkdtemp(join(tmpdir(), 'devpulse-smoke-mail-'));
  const child = spawn(
    process.execPath,
    ['--import', 'tsx', 'src/app.ts'],
    {
      cwd: process.cwd(),
      env: {
        ...process.env,
        NODE_ENV: 'test',
        PORT: String(port),
        DEVPULSE_DEV_MAIL_DIR: mailOutboxDirectory,
      },
      stdio: 'inherit',
    },
  );

  try {
    await waitForReadiness(baseUrl, child);

    const email = `integration-${crypto.randomUUID()}@example.test`;
    const registration = await fetch(`${baseUrl}/api/v1/auth/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        email,
        full_name: 'DevPulse Integration',
        password: 'Secur3!Passw0rd',
      }),
    });
    if (registration.status !== 201) {
      throw new Error(`Registration smoke test failed with HTTP ${registration.status}.`);
    }

    const setCookie = registration.headers.get('set-cookie');
    const sessionCookie = setCookie?.split(';', 1)[0];
    if (!sessionCookie) {
      throw new Error('Registration succeeded but did not set the session cookie.');
    }

    const currentUser = await fetch(`${baseUrl}/api/v1/auth/me`, {
      headers: { cookie: sessionCookie },
    });
    if (!currentUser.ok) {
      throw new Error(`Authenticated current-user request failed with HTTP ${currentUser.status}.`);
    }
    if (!(await currentUser.text()).includes(email)) {
      throw new Error('Current-user response did not contain the registered email.');
    }

    const unauthenticatedWorkspaces = await fetch(`${baseUrl}/api/v1/workspaces`);
    if (unauthenticatedWorkspaces.status !== 401) {
      throw new Error(`Unauthenticated workspace request returned HTTP ${unauthenticatedWorkspaces.status}.`);
    }

    const workspaceCreation = await fetch(`${baseUrl}/api/v1/workspaces`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        cookie: sessionCookie,
      },
      body: JSON.stringify({ name: 'Smoke Workspace', timezone: 'UTC' }),
    });
    if (workspaceCreation.status !== 201) {
      throw new Error(`Workspace creation smoke test failed with HTTP ${workspaceCreation.status}.`);
    }
    const workspaceBody = await workspaceCreation.json() as { id?: unknown };
    if (typeof workspaceBody.id !== 'string') {
      throw new Error('Workspace creation response did not contain an ID.');
    }

    const workspaceDetail = await fetch(`${baseUrl}/api/v1/workspaces/${workspaceBody.id}`, {
      headers: { cookie: sessionCookie },
    });
    if (!workspaceDetail.ok) {
      throw new Error(`Authorized workspace detail request failed with HTTP ${workspaceDetail.status}.`);
    }

    const flagUpdate = await fetch(`${baseUrl}/api/v1/workspaces/${workspaceBody.id}/flags`, {
      method: 'PATCH',
      headers: {
        'content-type': 'application/json',
        cookie: sessionCookie,
      },
      body: JSON.stringify({ pseudonymiseNames: true }),
    });
    if (!flagUpdate.ok) {
      throw new Error(`Workspace admin flag update failed with HTTP ${flagUpdate.status}.`);
    }

    const inviteEmail = `invite-${crypto.randomUUID()}@example.test`;
    const invitationCreation = await fetch(
      `${baseUrl}/api/v1/workspaces/${workspaceBody.id}/invitations`,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          cookie: sessionCookie,
        },
        body: JSON.stringify({ email: inviteEmail, role: 'developer' }),
      },
    );
    if (invitationCreation.status !== 201) {
      throw new Error(`Workspace invitation creation failed with HTTP ${invitationCreation.status}.`);
    }
    const invitationBody = await invitationCreation.json() as {
      results?: Array<{ email?: unknown; data?: { email?: unknown } }>;
    };
    const createdInvitation = invitationBody.results?.[0];
    if (!createdInvitation || createdInvitation.email !== null || createdInvitation.data?.email !== null) {
      throw new Error('Invitation response did not apply the workspace pseudonymisation flag.');
    }

    const outboxFiles = await readdir(mailOutboxDirectory);
    if (outboxFiles.length !== 1) {
      throw new Error(`Expected one local invitation outbox message; found ${outboxFiles.length}.`);
    }
    const outboxMessage = JSON.parse(
      await readFile(join(mailOutboxDirectory, outboxFiles[0]!), 'utf8'),
    ) as { rawToken?: unknown };
    if (typeof outboxMessage.rawToken !== 'string') {
      throw new Error('Local invitation outbox message did not contain a token.');
    }

    const invitationAcceptance = await fetch(
      `${baseUrl}/api/v1/invitations/${outboxMessage.rawToken}/accept`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          full_name: 'DevPulse Invited Developer',
          password: 'Secur3!Passw0rd',
          metrics_consent: true,
          ai_narrative_consent: false,
        }),
      },
    );
    if (invitationAcceptance.status !== 201) {
      throw new Error(`Invitation acceptance failed with HTTP ${invitationAcceptance.status}.`);
    }
    const acceptanceBody = await invitationAcceptance.json() as { membership_id?: unknown };
    const invitedCookie = invitationAcceptance.headers.get('set-cookie')?.split(';', 1)[0];
    if (typeof acceptanceBody.membership_id !== 'string' || !invitedCookie) {
      throw new Error('Invitation acceptance did not return a member ID and session cookie.');
    }

    const adminConsentOverride = await fetch(
      `${baseUrl}/api/v1/workspaces/${workspaceBody.id}/memberships/${acceptanceBody.membership_id}/consent`,
      {
        method: 'PATCH',
        headers: {
          'content-type': 'application/json',
          cookie: sessionCookie,
        },
        body: JSON.stringify({ action: 'pause' }),
      },
    );
    const overrideBody = await adminConsentOverride.json() as { error?: { code?: string } };
    if (adminConsentOverride.status !== 403 || overrideBody.error?.code !== 'CONSENT_SELF_ONLY') {
      throw new Error('An admin was able to override a developer consent state.');
    }

    const selfConsentUpdate = await fetch(
      `${baseUrl}/api/v1/workspaces/${workspaceBody.id}/memberships/${acceptanceBody.membership_id}/consent`,
      {
        method: 'PATCH',
        headers: {
          'content-type': 'application/json',
          cookie: invitedCookie,
        },
        body: JSON.stringify({ action: 'pause' }),
      },
    );
    if (!selfConsentUpdate.ok) {
      throw new Error(`Developer self-service consent update failed with HTTP ${selfConsentUpdate.status}.`);
    }

    const projectCreation = await fetch(`${baseUrl}/api/v1/workspaces/${workspaceBody.id}/projects`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        cookie: sessionCookie,
      },
      body: JSON.stringify({ name: 'Smoke Project' }),
    });
    if (projectCreation.status !== 201) {
      throw new Error(`Project creation smoke test failed with HTTP ${projectCreation.status}.`);
    }

    const projectsResponse = await fetch(`${baseUrl}/api/v1/workspaces/${workspaceBody.id}/projects`, {
      headers: { cookie: sessionCookie },
    });
    if (!projectsResponse.ok || !(await projectsResponse.text()).includes('Smoke Project')) {
      throw new Error(`Workspace project list smoke test failed with HTTP ${projectsResponse.status}.`);
    }

    const membersResponse = await fetch(`${baseUrl}/api/v1/workspaces/${workspaceBody.id}/members`, {
      headers: { cookie: sessionCookie },
    });
    if (!membersResponse.ok) {
      throw new Error(`Workspace member list failed with HTTP ${membersResponse.status}.`);
    }
    const membersBody = await membersResponse.json() as {
      items?: Array<{ full_name?: unknown; email?: unknown }>;
    };
    const self = membersBody.items?.find((item) =>
      typeof item.full_name === 'string' && /^member_[0-9a-f]{8}$/.test(item.full_name));
    if (
      !self
      || self.email !== null
    ) {
      throw new Error('Member list did not apply the workspace pseudonymisation flag.');
    }

    const consentResponse = await fetch(
      `${baseUrl}/api/v1/workspaces/${workspaceBody.id}/consent-states`,
      { headers: { cookie: sessionCookie } },
    );
    if (!consentResponse.ok) {
      throw new Error(`Consent state list failed with HTTP ${consentResponse.status}.`);
    }
    const consentBody = await consentResponse.json() as {
      items?: Array<{ full_name?: unknown; email?: unknown }>;
    };
    if (
      !consentBody.items?.some((item) =>
        typeof item.full_name === 'string'
        && item.full_name.startsWith('member_')
        && item.email === null)
    ) {
      throw new Error('Consent state list did not apply the workspace pseudonymisation flag.');
    }

    const today = new Date().toISOString().slice(0, 10);
    const teamDashboard = await fetch(
      `${baseUrl}/api/v1/workspaces/${workspaceBody.id}/dashboard/team?from=${today}&to=${today}`,
      { headers: { cookie: sessionCookie } },
    );
    if (!teamDashboard.ok) {
      throw new Error(`Team dashboard request failed with HTTP ${teamDashboard.status}.`);
    }

    console.log('PostgreSQL/Redis API smoke test passed: auth, workspace, invitations, consent self-service, projects, pseudonymisation, and team dashboard.');
    console.log(`Database target: ${new URL(config.databaseUrl).host}`);
  } finally {
    if (child.exitCode === null) {
      child.kill('SIGTERM');
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 5_000);
        child.once('exit', () => {
          clearTimeout(timer);
          resolve();
        });
      });
    }
    await rm(mailOutboxDirectory, { recursive: true, force: true });
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
