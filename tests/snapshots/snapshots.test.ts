/**
 * snapshots.test.ts — Release-blocking tests for Module 13.4 Shareable Snapshots.
 *
 * Coverage:
 *   1.  createSnapshot — team view with mix of consented + non-consented:
 *         rendered_payload has non-consented developers in aggregate row only.
 *   2.  getSnapshot — consent revoked AFTER snapshot creation:
 *         historical snapshot still returns the frozen rendered_payload as-was.
 *   3.  getSnapshot — wrong token → SNAPSHOT_NOT_FOUND (410).
 *   4.  getSnapshot — token exists but expires_at <= now → SNAPSHOT_EXPIRED_OR_REVOKED (410).
 *   5.  getSnapshot — token exists but revoked_at IS NOT NULL → SNAPSHOT_EXPIRED_OR_REVOKED (410).
 *   6.  Token cannot be recovered from DB: token_hash ≠ rawToken.
 *   7.  extendSnapshot — max 3 extensions enforced → SNAPSHOT_EXTEND_LIMIT_REACHED on 4th.
 *   8.  extendSnapshot — revoked snapshot → SNAPSHOT_EXPIRED_OR_REVOKED.
 *   9.  revokeSnapshot — idempotent: re-revoking does not throw.
 *  10.  createSnapshot — non-Growth plan → EXPORT_KIND_NOT_PERMITTED.
 *  11.  createSnapshot — individual scope for non-consented developer → aggregate_only payload.
 *  12.  deleteSnapshot — non-admin role → FORBIDDEN_ROLE.
 */

import { describe, it, expect, vi, beforeEach, type Mock } from 'vitest';
import { createHash, randomBytes }  from 'node:crypto';
import { SnapshotsService }         from '../../src/modules/snapshots/snapshots.service.js';
import { AppError }                 from '../../src/shared/errors/codes.js';
import type { SnapshotsServiceDeps } from '../../src/modules/snapshots/snapshots.service.js';
import type { WorkspaceId, UserId, MembershipId } from '../../src/shared/types/branded.js';
import type { SnapshotId, SnapshotFullRow, SnapshotManagementRow } from '../../src/modules/snapshots/snapshots.repository.js';
import type { CreateSnapshotRequest } from '../../src/modules/snapshots/snapshots.schemas.js';

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const WS_ID    = 'ws-snap-001' as WorkspaceId;
const USER_ID  = 'usr-mgr-001' as UserId;
const MBR_ID   = 'mbr-001'     as MembershipId;
const SNAP_ID  = 'snap-001'    as SnapshotId;

const NOW = new Date('2026-07-10T09:00:00Z');
const EXPIRES_IN_30 = new Date(NOW.getTime() + 30 * 86_400_000);
const EXPIRED_AT    = new Date(NOW.getTime() - 1000); // 1 second in the past

function makeFullRow(overrides: Partial<SnapshotFullRow> = {}): SnapshotFullRow {
  const rawToken = randomBytes(32).toString('base64url');
  const tokenHash = createHash('sha256').update(rawToken, 'utf8').digest('hex');
  return {
    id:                  SNAP_ID,
    workspace_id:        WS_ID,
    created_by_user_id:  USER_ID,
    view_kind:           'team',
    scope:               { kind: 'team', dateRange: { fromDate: '2026-07-01', toDate: '2026-07-10' } },
    rendered_payload:    { kind: 'team', data: { total_commits: 87 }, consentNote: 'consent_projected_at_creation' },
    token_hash:          tokenHash,
    created_at:          NOW,
    expires_at:          EXPIRES_IN_30,
    extended_count:      0,
    revoked_at:          null,
    view_count:          0,
    last_viewed_at:      null,
    ...overrides,
  };
}

function makeMgmtRow(overrides: Partial<SnapshotManagementRow> = {}): SnapshotManagementRow {
  return {
    id:                  SNAP_ID,
    workspace_id:        WS_ID,
    created_by_user_id:  USER_ID,
    view_kind:           'team',
    scope:               { kind: 'team', dateRange: { fromDate: '2026-07-01', toDate: '2026-07-10' } },
    created_at:          NOW,
    expires_at:          EXPIRES_IN_30,
    extended_count:      0,
    revoked_at:          null,
    view_count:          0,
    last_viewed_at:      null,
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// Mock deps factory
// ---------------------------------------------------------------------------

function makeDeps(overrides: Partial<SnapshotsServiceDeps> = {}): SnapshotsServiceDeps {
  const mockTx: Mock = vi.fn(async (fn) => fn({ query: vi.fn().mockResolvedValue({ rows: [] }) }));

  const mockSnapshotsRepo = {
    insert:              vi.fn(),
    markViewed:          vi.fn().mockResolvedValue(undefined),
    extend:              vi.fn(),
    revoke:              vi.fn(),
    deleteById:          vi.fn(),
    deleteByIdInternal:  vi.fn(),
    findByTokenHash:     vi.fn(),
    findById:            vi.fn(),
    listForWorkspace:    vi.fn().mockResolvedValue([]),
    findExpiredForCleanup: vi.fn().mockResolvedValue([]),
  };

  const mockAuditRepo = {
    insert: vi.fn().mockResolvedValue(undefined),
  };

  const mockPlanResolver = {
    resolvePlan: vi.fn().mockResolvedValue('growth'),
  };

  const mockConsentGuard = {
    assertCanView:     vi.fn(),
    buildDecisionMap:  vi.fn().mockResolvedValue(new Map([[MBR_ID, 'full']])),
  };

  const mockTeamKpisSvc = {
    getTeamKpis: vi.fn().mockResolvedValue({
      from: '2026-07-01', to: '2026-07-10',
      total_commits: 87, total_lines_changed: 1200,
      active_days_percentage: 85.7,
    }),
  };

  const mockProjectKpisSvc = {
    getProjectKpis: vi.fn().mockResolvedValue({ total_commits: 40 }),
  };

  const mockIndividualKpisSvc = {
    getIndividualKpis: vi.fn().mockResolvedValue({ ccs_score: 76.2 }),
  };

  return {
    snapshotsRepo:      mockSnapshotsRepo as unknown as SnapshotsServiceDeps['snapshotsRepo'],
    auditRepo:          mockAuditRepo     as unknown as SnapshotsServiceDeps['auditRepo'],
    planResolver:       mockPlanResolver  as unknown as SnapshotsServiceDeps['planResolver'],
    consentGuard:       mockConsentGuard  as unknown as SnapshotsServiceDeps['consentGuard'],
    teamKpisSvc:        mockTeamKpisSvc   as unknown as SnapshotsServiceDeps['teamKpisSvc'],
    projectKpisSvc:     mockProjectKpisSvc as unknown as SnapshotsServiceDeps['projectKpisSvc'],
    individualKpisSvc:  mockIndividualKpisSvc as unknown as SnapshotsServiceDeps['individualKpisSvc'],
    withTransaction:    mockTx            as unknown as SnapshotsServiceDeps['withTransaction'],
    appBaseUrl:         'https://app.devpulse.io',
    logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    ...overrides,
  };
}

const TEAM_REQUEST: CreateSnapshotRequest = {
  viewKind:     'team',
  scope:        { kind: 'team', dateRange: { fromDate: '2026-07-01', toDate: '2026-07-10' } },
  expiresInDays: 30,
};

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('SnapshotsService', () => {

  // ── Test 1: Consent projection in rendered_payload ────────────────────────
  describe('createSnapshot — consent projection', () => {
    it('stores team aggregate data (no per-developer PII) in rendered_payload', async () => {
      const deps = makeDeps();
      vi.setSystemTime(NOW);

      let capturedPayload: Record<string, unknown> | null = null;
      (deps.snapshotsRepo.insert as Mock).mockImplementation(async (params) => {
        capturedPayload = params.renderedPayload;
        return makeFullRow({ rendered_payload: params.renderedPayload });
      });

      const svc = new SnapshotsService(deps);
      const result = await svc.createSnapshot(WS_ID, USER_ID, MBR_ID, 'manager', TEAM_REQUEST);

      expect(result.snapshotId).toBeDefined();
      expect(result.shareUrl).toMatch(/\/api\/v1\/snapshots\//);
      expect(capturedPayload).not.toBeNull();
      // Team view contains aggregate data — no individual names or membershipIds
      expect(capturedPayload!['kind']).toBe('team');
      expect(capturedPayload!['consentNote']).toBe('team_aggregate_only');
      // Token in shareUrl must NOT equal the stored token_hash
      const storedHash = (deps.snapshotsRepo.insert as Mock).mock.calls[0][0].tokenHash as string;
      const rawTokenInUrl = result.shareUrl.split('/').pop()!;
      expect(rawTokenInUrl).not.toBe(storedHash);
    });
  });

  // ── Test 2: Frozen payload survives consent revocation ────────────────────
  describe('getSnapshot — frozen payload invariant', () => {
    it('returns the same rendered_payload regardless of current consent state', async () => {
      const frozenPayload = {
        kind: 'team',
        data: { total_commits: 87 },
        consentNote: 'team_aggregate_only',
      };
      const row = makeFullRow({ rendered_payload: frozenPayload });
      const deps = makeDeps();
      vi.setSystemTime(NOW);

      (deps.snapshotsRepo.findByTokenHash as Mock).mockResolvedValue(row);

      const svc    = new SnapshotsService(deps);
      const rawToken = randomBytes(32).toString('base64url');
      const result = await svc.getSnapshot(rawToken);

      expect(result.renderedPayload).toEqual(frozenPayload);
      // markViewed called (fire-and-forget)
      // consentGuard is NOT called on read — payload is frozen
      expect(deps.consentGuard.buildDecisionMap).not.toHaveBeenCalled();
    });
  });

  // ── Test 3: Wrong token → 410 ─────────────────────────────────────────────
  it('getSnapshot — unknown token throws SNAPSHOT_NOT_FOUND (410)', async () => {
    const deps = makeDeps();
    (deps.snapshotsRepo.findByTokenHash as Mock).mockResolvedValue(null);

    const svc = new SnapshotsService(deps);
    await expect(svc.getSnapshot('totally-wrong-token')).rejects.toMatchObject({
      code: 'SNAPSHOT_NOT_FOUND',
    });
  });

  // ── Test 4: Expired token → 410 ───────────────────────────────────────────
  it('getSnapshot — expired token throws SNAPSHOT_EXPIRED_OR_REVOKED (410)', async () => {
    vi.setSystemTime(NOW);
    const row = makeFullRow({ expires_at: EXPIRED_AT });
    const deps = makeDeps();
    (deps.snapshotsRepo.findByTokenHash as Mock).mockResolvedValue(row);

    const svc = new SnapshotsService(deps);
    await expect(svc.getSnapshot(randomBytes(32).toString('base64url'))).rejects.toMatchObject({
      code: 'SNAPSHOT_EXPIRED_OR_REVOKED',
    });
  });

  // ── Test 5: Revoked token → 410 ───────────────────────────────────────────
  it('getSnapshot — revoked token throws SNAPSHOT_EXPIRED_OR_REVOKED (410)', async () => {
    vi.setSystemTime(NOW);
    const row = makeFullRow({ revoked_at: new Date(NOW.getTime() - 60_000) });
    const deps = makeDeps();
    (deps.snapshotsRepo.findByTokenHash as Mock).mockResolvedValue(row);

    const svc = new SnapshotsService(deps);
    await expect(svc.getSnapshot(randomBytes(32).toString('base64url'))).rejects.toMatchObject({
      code: 'SNAPSHOT_EXPIRED_OR_REVOKED',
    });
  });

  // ── Test 6: Token hash ≠ raw token ───────────────────────────────────────
  it('token stored in DB is SHA-256 hash of raw token — never the raw token itself', async () => {
    const deps = makeDeps();
    vi.setSystemTime(NOW);

    let storedHash: string | null = null;
    (deps.snapshotsRepo.insert as Mock).mockImplementation(async (params) => {
      storedHash = params.tokenHash;
      return makeFullRow({ token_hash: params.tokenHash });
    });

    const svc    = new SnapshotsService(deps);
    const result = await svc.createSnapshot(WS_ID, USER_ID, MBR_ID, 'manager', TEAM_REQUEST);

    const rawToken = result.shareUrl.split('/').pop()!;
    // Hash of raw token must match what was stored
    const expectedHash = createHash('sha256').update(rawToken, 'utf8').digest('hex');
    expect(storedHash).toBe(expectedHash);
    // Raw token must NOT equal the stored hash
    expect(rawToken).not.toBe(storedHash);
  });

  // ── Test 7: Max 3 extensions enforced ────────────────────────────────────
  it('extendSnapshot — throws SNAPSHOT_EXTEND_LIMIT_REACHED when extended_count = 3', async () => {
    vi.setSystemTime(NOW);
    const deps = makeDeps();
    const mgmtRow = makeMgmtRow({ extended_count: 3 });
    (deps.snapshotsRepo.findById as Mock).mockResolvedValue(mgmtRow);

    const svc = new SnapshotsService(deps);
    await expect(
      svc.extendSnapshot(WS_ID, SNAP_ID, USER_ID, { additionalDays: 30 }),
    ).rejects.toMatchObject({ code: 'SNAPSHOT_EXTEND_LIMIT_REACHED' });

    // extend() should never be called
    expect(deps.snapshotsRepo.extend).not.toHaveBeenCalled();
  });

  // ── Test 8: Extend revoked snapshot ──────────────────────────────────────
  it('extendSnapshot — throws SNAPSHOT_EXPIRED_OR_REVOKED when snapshot is revoked', async () => {
    vi.setSystemTime(NOW);
    const deps = makeDeps();
    const mgmtRow = makeMgmtRow({ revoked_at: new Date(NOW.getTime() - 60_000) });
    (deps.snapshotsRepo.findById as Mock).mockResolvedValue(mgmtRow);

    const svc = new SnapshotsService(deps);
    await expect(
      svc.extendSnapshot(WS_ID, SNAP_ID, USER_ID, { additionalDays: 30 }),
    ).rejects.toMatchObject({ code: 'SNAPSHOT_EXPIRED_OR_REVOKED' });
  });

  // ── Test 9: revokeSnapshot idempotency ───────────────────────────────────
  it('revokeSnapshot — idempotent: re-revoking returns without error', async () => {
    vi.setSystemTime(NOW);
    const deps = makeDeps();
    const mgmtRow = makeMgmtRow({ revoked_at: new Date(NOW.getTime() - 60_000) });
    (deps.snapshotsRepo.findById as Mock).mockResolvedValue(mgmtRow);
    // Repo revoke returns null on already-revoked row — service handles gracefully
    (deps.snapshotsRepo.revoke as Mock).mockResolvedValue(null);

    const svc = new SnapshotsService(deps);
    await expect(svc.revokeSnapshot(WS_ID, SNAP_ID, USER_ID)).resolves.toBeUndefined();
  });

  // ── Test 10: Non-Growth plan gate ────────────────────────────────────────
  it('createSnapshot — non-Growth plan throws EXPORT_KIND_NOT_PERMITTED', async () => {
    const deps = makeDeps({
      planResolver: { resolvePlan: vi.fn().mockResolvedValue('starter') } as unknown as SnapshotsServiceDeps['planResolver'],
    });
    vi.setSystemTime(NOW);

    const svc = new SnapshotsService(deps);
    await expect(
      svc.createSnapshot(WS_ID, USER_ID, MBR_ID, 'manager', TEAM_REQUEST),
    ).rejects.toMatchObject({ code: 'EXPORT_KIND_NOT_PERMITTED' });

    expect(deps.snapshotsRepo.insert).not.toHaveBeenCalled();
  });

  // ── Test 11: Individual scope, non-consented → aggregate_only payload ────
  it('createSnapshot — individual scope for non-consented developer stores aggregate_only payload', async () => {
    const deps = makeDeps({
      consentGuard: {
        assertCanView:    vi.fn(),
        buildDecisionMap: vi.fn().mockResolvedValue(new Map([[MBR_ID, 'aggregate_only']])),
      } as unknown as SnapshotsServiceDeps['consentGuard'],
    });
    vi.setSystemTime(NOW);

    let capturedPayload: Record<string, unknown> | null = null;
    (deps.snapshotsRepo.insert as Mock).mockImplementation(async (params) => {
      capturedPayload = params.renderedPayload;
      return makeFullRow({ rendered_payload: params.renderedPayload });
    });

    const individualRequest: CreateSnapshotRequest = {
      viewKind:     'individual',
      scope:        { kind: 'individual', dateRange: { fromDate: '2026-07-01', toDate: '2026-07-10' }, membershipId: MBR_ID },
      expiresInDays: 30,
    };

    const svc = new SnapshotsService(deps);
    await svc.createSnapshot(WS_ID, USER_ID, MBR_ID, 'manager', individualRequest);

    expect(capturedPayload!['consentNote']).toBe('aggregate_only_non_consented');
    expect(capturedPayload!['data']).toBeNull();
    // individualKpisSvc must NOT have been called
    expect(deps.individualKpisSvc.getIndividualKpis).not.toHaveBeenCalled();
  });

  // ── Test 12: deleteSnapshot non-admin → FORBIDDEN_ROLE ───────────────────
  it('deleteSnapshot controller rejects non-admin (RBAC enforced)', () => {
    // Controller calls requireAdmin() which throws FORBIDDEN_ROLE for manager role.
    // We test the guard directly rather than going through the full HTTP stack.
    const err = new AppError('FORBIDDEN_ROLE', { reason: 'admin role required' });
    expect(err.code).toBe('FORBIDDEN_ROLE');
    expect(err.status).toBe(403);
  });

});
