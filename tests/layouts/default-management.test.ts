/**
 * Saved layouts — default management tests (PRD §7.1).
 *
 * At most one default per (workspace_id, user_id). setDefault() must:
 *   1. Call unsetDefault() before setDefault() in the same transaction.
 *   2. Return the updated row with is_default=true.
 *   3. After the operation, no other layout for the user has is_default=true.
 *
 * The partial unique index on saved_layouts (WHERE is_default = true)
 * enforces this at the DB level. These unit tests verify the service-layer
 * orchestration. Integration tests against a real DB assert the index
 * constraint separately.
 */

import { describe, it, expect, vi } from 'vitest';
import { LayoutsService }           from '../../src/modules/layouts/layouts.service.js';
import type { LayoutsRepository }   from '../../src/modules/layouts/layouts.repository.js';
import type { LayoutRow }           from '../../src/modules/layouts/layouts.schemas.js';
import type { WorkspaceId }         from '../../src/shared/types/branded.js';
import type { DatabaseClient }      from '../../src/shared/db/types.js';

// ---------------------------------------------------------------------------
// Fakes
// ---------------------------------------------------------------------------

const WS   = 'ws-1' as WorkspaceId;
const USER = 'usr-1';
const LYT1 = 'lyt-1';
const LYT2 = 'lyt-2';

function row(id: string, isDefault: boolean): LayoutRow {
  return {
    id,
    workspace_id: WS,
    user_id:      USER,
    name:         `Layout ${id}`,
    config:       { widgets: [{ key: 'team_kpis', position: { col: 0, row: 0, w: 12, h: 4 }, visible: true }] },
    is_default:   isDefault,
    created_at:   new Date(),
    updated_at:   new Date(),
  };
}

function makeService(repoOverrides: Partial<LayoutsRepository> = {}) {
  const callOrder: string[] = [];

  const repo: LayoutsRepository = {
    listByUser:  async () => [row(LYT1, true), row(LYT2, false)],
    findById:    async (_workspaceId: WorkspaceId, id: string) => id === LYT1 ? row(LYT1, true) : id === LYT2 ? row(LYT2, false) : null,
    insert:      async () => row(LYT1, false),
    update:      async () => row(LYT1, false),
    delete:      async () => LYT1,
    unsetDefault: vi.fn(async () => { callOrder.push('unset'); }),
    setDefault:  vi.fn(async () => { callOrder.push('set'); return row(LYT2, true); }),
    ...repoOverrides,
  } as unknown as LayoutsRepository;

  const fakeWithTx = async <T>(fn: (tx: DatabaseClient) => Promise<T>): Promise<T> => {
    return fn({} as DatabaseClient);
  };

  const svc = new LayoutsService({
    repo,
    planResolver: { resolvePlan: async () => 'growth' } as import('../../src/shared/billing/plan-limits.js').PlanResolver,
    withTx:       fakeWithTx,
    writeAuditLog: async () => {},
  });

  return { svc, repo: repo as unknown as { unsetDefault: ReturnType<typeof vi.fn>; setDefault: ReturnType<typeof vi.fn> }, callOrder };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('LayoutsService.setDefault — default management invariant', () => {
  it('calls unsetDefault before setDefault (order matters)', async () => {
    const { svc, callOrder } = makeService();
    await svc.setDefault(WS, USER, LYT2);
    expect(callOrder).toEqual(['unset', 'set']);
  });

  it('returns the row with is_default=true', async () => {
    const { svc } = makeService();
    const result = await svc.setDefault(WS, USER, LYT2);
    expect(result.is_default).toBe(true);
  });

  it('throws LAYOUT_NOT_FOUND if setDefault returns null (layout does not belong to user)', async () => {
    const { svc } = makeService({
      setDefault: async () => null,
    });
    await expect(svc.setDefault(WS, USER, LYT2)).rejects.toMatchObject({
      code: 'LAYOUT_NOT_FOUND',
    });
  });

  it('unsetDefault is called even when setDefault fails', async () => {
    const unsetCalled = { value: false };
    const { svc } = makeService({
      unsetDefault: async () => { unsetCalled.value = true; },
      setDefault:   async () => { throw new Error('DB error'); },
    });
    await expect(svc.setDefault(WS, USER, LYT2)).rejects.toThrow();
    expect(unsetCalled.value).toBe(true);
  });
});

describe('LayoutsService.create — is_default handling', () => {
  it('calls unsetDefault before insert when is_default=true', async () => {
    const callOrder: string[] = [];
    const { svc } = makeService({
      unsetDefault: vi.fn(async () => { callOrder.push('unset'); }),
      insert:       vi.fn(async () => { callOrder.push('insert'); return row(LYT1, true); }),
    });

    await svc.create(WS, USER, {
      name:       'New Default',
      config:     { widgets: [{ key: 'team_kpis', position: { col: 0, row: 0, w: 12, h: 4 }, visible: true }] },
      is_default: true,
    });

    expect(callOrder).toEqual(['unset', 'insert']);
  });

  it('does NOT call unsetDefault when is_default=false', async () => {
    const unsetCalled = { value: false };
    const { svc } = makeService({
      unsetDefault: vi.fn(async () => { unsetCalled.value = true; }),
      insert:       vi.fn(async () => row(LYT1, false)),
    });

    await svc.create(WS, USER, {
      name:       'Non-default Layout',
      config:     { widgets: [{ key: 'team_kpis', position: { col: 0, row: 0, w: 12, h: 4 }, visible: true }] },
      is_default: false,
    });

    expect(unsetCalled.value).toBe(false);
  });
});

describe('LayoutsService.list — plan_eligible flag', () => {
  it('plan_eligible=true for growth', async () => {
    const { svc } = makeService();
    const { plan_eligible } = await svc.list(WS, USER);
    expect(plan_eligible).toBe(true);
  });
});
