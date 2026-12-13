import { describe, expect, it, vi } from 'vitest';
import type { Request, Response } from '../../src/shared/http/types.js';
import type { MembersManagementService } from '../../src/modules/members/members-management.service.js';
import type { ConsentMgmtService } from '../../src/modules/consent/consent-mgmt.service.js';
import type { InvitationsService } from '../../src/modules/invitations/invitations.service.js';
import { listMembers } from '../../src/modules/members/members-management.controller.js';
import { listConsentStates } from '../../src/modules/consent/consent-mgmt.controller.js';
import { createInvitations } from '../../src/modules/invitations/invitations.controller.js';

const workspaceId = '11111111-1111-4111-8111-111111111111';
const membershipId = '22222222-2222-4222-8222-222222222222';

function makeRequest(pseudonymiseNames: boolean): Request {
  return {
    params: { workspaceId },
    query: {},
    workspace: {
      id: workspaceId,
      timezone: 'UTC',
      retention_months: 12,
      pseudonymise: pseudonymiseNames,
      pseudonymise_names: pseudonymiseNames,
    },
  } as unknown as Request;
}

function makeResponse(): Response & { status: ReturnType<typeof vi.fn>; json: ReturnType<typeof vi.fn> } {
  const response = {
    status: vi.fn().mockReturnThis(),
    json: vi.fn().mockReturnThis(),
  };
  return response as unknown as Response & typeof response;
}

describe('mounted member and consent pseudonymisation', () => {
  it('redacts member names, emails, and linked identities when enabled', async () => {
    const service = {
      listMembers: vi.fn().mockResolvedValue({
        items: [{
          membership_id: membershipId,
          full_name: 'Ada Lovelace',
          email: 'ada@example.test',
          platform_usernames: [{ id: 'identity-id', handle: 'ada' }],
        }],
        nextCursor: null,
      }),
    };
    const response = makeResponse();

    await listMembers(
      makeRequest(true),
      response,
      service as unknown as MembersManagementService,
    );

    expect(response.json).toHaveBeenCalledWith({
      items: [{
        membership_id: membershipId,
        full_name: 'member_22222222',
        email: null,
        platform_usernames: [],
      }],
      nextCursor: null,
    });
  });

  it('redacts names and emails from consent-state results when enabled', async () => {
    const service = {
      listConsentStates: vi.fn().mockResolvedValue({
        summary: {},
        items: [{
          membership_id: membershipId,
          full_name: 'Ada Lovelace',
          email: 'ada@example.test',
        }],
        nextCursor: null,
      }),
    };
    const response = makeResponse();

    await listConsentStates(
      makeRequest(true),
      response,
      service as unknown as ConsentMgmtService,
    );

    expect(response.json).toHaveBeenCalledWith({
      summary: {},
      items: [{
        membership_id: membershipId,
        full_name: 'member_22222222',
        email: null,
      }],
      nextCursor: null,
    });
  });

  it('redacts invitation email fields when enabled', async () => {
    const service = {
      create: vi.fn().mockResolvedValue({
        results: [{
          ok: true,
          email: 'ada@example.test',
          data: { id: 'invitation-id', email: 'ada@example.test' },
        }],
      }),
    };
    const request = {
      ...makeRequest(true),
      body: { email: 'ada@example.test', role: 'developer' },
      user: { userId: 'user-id' },
    } as unknown as Request;
    const response = makeResponse();

    await createInvitations(
      request,
      response,
      service as unknown as InvitationsService,
    );

    expect(response.status).toHaveBeenCalledWith(201);
    expect(response.json).toHaveBeenCalledWith({
      results: [{
        ok: true,
        email: null,
        data: { id: 'invitation-id', email: null },
      }],
    });
  });
});
