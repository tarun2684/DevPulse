import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { InvitationMailer } from '../../modules/members/members-management.service.js';
import type { ConsentInvitationMailer } from '../../modules/consent/consent-mgmt.service.js';

type LocalMail = {
  kind: 'invitation' | 'member_reinvite' | 'consent_invitation';
  to: string;
  membershipId?: string;
  rawToken: string;
  expiresAt: string;
  workspaceId: string;
  role?: string;
};

export class LocalDevMailer implements InvitationMailer, ConsentInvitationMailer {
  constructor(private readonly outboxDirectory: string) {}

  async sendReinvite(options: {
    email: string;
    role: string;
    membershipId: string;
    rawToken: string;
    expiresAt: Date;
    workspaceId: string;
  }): Promise<void> {
    await this.#write({
      kind: 'member_reinvite',
      to: options.email,
      membershipId: options.membershipId,
      rawToken: options.rawToken,
      expiresAt: options.expiresAt.toISOString(),
      workspaceId: options.workspaceId,
      role: options.role,
    });
  }

  async sendConsentInvitation(options: {
    toEmail: string;
    membershipId: string;
    rawToken: string;
    expiresAt: Date;
    workspaceId: string;
  }): Promise<void> {
    await this.#write({
      kind: 'consent_invitation',
      to: options.toEmail,
      membershipId: options.membershipId,
      rawToken: options.rawToken,
      expiresAt: options.expiresAt.toISOString(),
      workspaceId: options.workspaceId,
    });
  }

  async enqueue(job: unknown): Promise<void> {
    if (!isInvitationEmailJob(job)) {
      throw new TypeError('Unsupported local invitation email job.');
    }

    await this.#write({
      kind: 'invitation',
      to: job.email,
      rawToken: job.rawToken,
      expiresAt: job.expiresAt.toISOString(),
      workspaceId: job.workspaceId,
      role: job.role,
    });
  }

  async #write(message: LocalMail): Promise<void> {
    await mkdir(this.outboxDirectory, { recursive: true });
    const filename = `${Date.now()}-${randomUUID()}.json`;
    await writeFile(
      join(this.outboxDirectory, filename),
      `${JSON.stringify(message, null, 2)}\n`,
      { encoding: 'utf8', flag: 'wx', mode: 0o600 },
    );
  }
}

interface InvitationEmailJob {
  type: 'invitation';
  email: string;
  role: string;
  workspaceId: string;
  rawToken: string;
  expiresAt: Date;
}

function isInvitationEmailJob(value: unknown): value is InvitationEmailJob {
  if (typeof value !== 'object' || value === null) return false;
  const job = value as Record<string, unknown>;
  return job['type'] === 'invitation'
    && typeof job['email'] === 'string'
    && typeof job['role'] === 'string'
    && typeof job['workspaceId'] === 'string'
    && typeof job['rawToken'] === 'string'
    && job['expiresAt'] instanceof Date;
}
