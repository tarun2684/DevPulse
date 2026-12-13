import { describe, expect, it, vi } from 'vitest';
import { createAuthGuard, createWorkspaceGuard, requireWorkspaceRole } from '../../src/shared/http/guards.js';
import type { Request, Response } from '../../src/shared/http/types.js';
import type { SessionsRepository } from '../../src/modules/auth/sessions.repository.js';
import type { MembershipsRepository } from '../../src/modules/memberships/memberships.repository.js';

function makeRequest(overrides: Record<string, unknown> = {}): Request {
  return {
    cookies: {},
    headers: {},
    params: {},
    ...overrides,
  } as unknown as Request;
}

function makeResponse() {
  const res = {
    status: vi.fn().mockReturnThis(),
    json: vi.fn().mockReturnThis(),
  };
  return res as unknown as Response & typeof res;
}

describe('shared HTTP guards', () => {
  it('rejects unauthenticated requests before looking up a session', async () => {
    const findActiveByTokenHash = vi.fn();
    const guard = createAuthGuard({ findActiveByTokenHash } as unknown as SessionsRepository);
    const req = makeRequest();
    const res = makeResponse();

    await guard(req, res, vi.fn());

    expect(res.status).toHaveBeenCalledWith(401);
    expect(findActiveByTokenHash).not.toHaveBeenCalled();
  });

  it('resolves a bearer session into the authenticated request context', async () => {
    const findActiveByTokenHash = vi.fn().mockResolvedValue({
      id: 'session-id',
      user_id: 'user-id',
    });
    const guard = createAuthGuard({ findActiveByTokenHash } as unknown as SessionsRepository);
    const req = makeRequest({ headers: { authorization: 'Bearer secret-token' } });

    await guard(req, makeResponse(), vi.fn());

    expect(findActiveByTokenHash).toHaveBeenCalledWith(
      '930bbdc51b6aed5c2a5678fd6e28dee7a05e8a4b643cfc0b4427c3efb86c0d94',
    );
    expect(req.user).toMatchObject({ id: 'user-id', userId: 'user-id', sessionId: 'session-id' });
  });

  it('loads workspace membership context and enforces allowed roles', async () => {
    const findActiveForUserAndWorkspace = vi.fn().mockResolvedValue({
      id: 'membership-id',
      workspace_id: '11111111-1111-4111-8111-111111111111',
      user_id: 'user-id',
      role: 'manager',
      timezone: 'UTC',
      retention_months: 12,
      pseudonymise: false,
      pseudonymise_names: false,
    });
    const guard = createWorkspaceGuard({ findActiveForUserAndWorkspace } as unknown as MembershipsRepository);
    const req = makeRequest({
      user: { userId: 'user-id', id: 'user-id', sessionId: 'session-id' },
      params: { workspaceId: '11111111-1111-4111-8111-111111111111' },
    });
    const next = vi.fn();

    await guard(req, makeResponse(), next);

    expect(req.workspace).toEqual({
      id: '11111111-1111-4111-8111-111111111111',
      timezone: 'UTC',
      retention_months: 12,
      pseudonymise: false,
      pseudonymise_names: false,
    });
    expect(req.workspaceMembership.role).toBe('manager');
    expect(req.viewer).toEqual({
      membershipId: 'membership-id',
      userId: 'user-id',
      role: 'manager',
      workspaceId: '11111111-1111-4111-8111-111111111111',
    });

    const allowManager = vi.fn();
    requireWorkspaceRole('manager')(req, makeResponse(), allowManager);
    expect(allowManager).toHaveBeenCalledOnce();

    const denyDeveloper = vi.fn();
    requireWorkspaceRole('developer')(req, makeResponse(), denyDeveloper);
    expect(denyDeveloper).toHaveBeenCalledWith(expect.objectContaining({ code: 'FORBIDDEN_ROLE' }));
  });
});
