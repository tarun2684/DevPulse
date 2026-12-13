import { describe, expect, it, vi } from 'vitest';
import { ConsentService } from '../../src/modules/consent/consent.service.js';
import type { ConsentRepository } from '../../src/modules/consent/consent.repository.js';
import type { MembershipsRepository } from '../../src/modules/memberships/memberships.repository.js';
import type { AuditRepository } from '../../src/modules/audit/audit.repository.js';
import type { DatabaseTransaction } from '../../src/shared/db/types.js';
import type { MembershipId, WorkspaceId } from '../../src/shared/types/branded.js';

const workspaceId = '11111111-1111-4111-8111-111111111111';
const otherWorkspaceId = '33333333-3333-4333-8333-333333333333';
const membershipId = '22222222-2222-4222-8222-222222222222';

describe('ConsentService workspace-scoped reads', () => {
  it('does not return consent for a membership outside the active workspace', async () => {
    const findWithConsent = vi.fn().mockResolvedValue({
      membership_id: membershipId,
      workspace_id: otherWorkspaceId,
    });
    const findByMembershipId = vi.fn();
    const service = new ConsentService(
      { findByMembershipId } as unknown as ConsentRepository,
      { findWithConsent } as unknown as MembershipsRepository,
      {} as AuditRepository,
      vi.fn() as unknown as DatabaseTransaction,
    );

    await expect(
      service.getConsentState(membershipId as MembershipId, workspaceId as WorkspaceId),
    ).resolves.toBeNull();
    expect(findByMembershipId).not.toHaveBeenCalled();
  });
});
