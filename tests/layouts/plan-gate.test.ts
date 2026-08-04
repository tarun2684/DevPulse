/**
 * Saved layouts — plan gate tests (PRD §7.1, §12.1, Rules §8.4.8).
 *
 * Saved layouts are Growth plan only.
 *   - POST / PATCH / DELETE / POST .../default → Growth required, Free/Starter → 403
 *   - GET → allowed on all plans; plan_eligible reflects the plan
 *
 * Rules §14.4: prefer fakes over mocks; Rules §14.5: no DB mock (unit tests
 * here use fakes; integration tests against real Postgres are separate).
 */

import { describe, it, expect } from 'vitest';
import { LayoutsService }       from '../../src/modules/layouts/layouts.service.js';
import type { LayoutsRepository } from '../../src/modules/layouts/layouts.repository.js';
import type { LayoutRow, CreateLayoutBody } from '../../src/modules/layouts/layouts.schemas.js';
import type { Plan, PlanResolver }          from '../../src/shared/billing/plan-limits.js';
import type { WorkspaceId }                 from '../../src/shared/types/branded.js';
import type { DatabaseClient }              from '../../src/shared/db/types.js';

// ---------------------------------------------------------------------------
// Fakes
// ---------------------------------------------------------------------------

function makePlanResolver(plan: Plan): PlanResolver {
  return { resolvePlan: async () => plan } as PlanResolver;
}

function makeRepo(overrides: Partial<LayoutsRepository> = {}): LayoutsRepository {
  const defaultLayout: LayoutRow = {
    id:           'lyt-1',
    workspace_id: 'ws-1',
    user_id:      'usr-1',
    name:         'Test Layout',
    config:       { widgets: [{ key: 'team_kpis', position: { col: 0, row: 0, w: 12, h: 4 }, visible: true }] },
    is_default:   false,
    created_at:   new Date('2026-06-15'),
    updated_at:   new Date('2026-06-15'),
  };

  return {
    listByUser:  async () => [defaultLayout],
    findById:    async () => defaultLayout,
    insert:      async () => defaultLayout,
    update:      async () => defaultLayout,
    delete:      async () => 'lyt-1',
    unsetDefault: async () => {},
    setDefault:  async () => ({ ...defaultLayout, is_default: true }),
    ...overrides,
  } as unknown as LayoutsRepository;
}

// Fake withTx that runs the callback with a stub client.
const fakeWithTx = async <T>(fn: (tx: DatabaseClient) => Promise<T>): Promise<T> => {
  return fn({} as DatabaseClient);
};


function makeService(plan: Plan, repoOverrides: Partial<LayoutsRepository> = {}): LayoutsService {
  return new LayoutsService({
    repo:          makeRepo(repoOverrides),
    planResolver:  makePlanResolver(plan),
    withTx:        fakeWithTx,
    writeAuditLog: async () => {},
  });
}

const WS     = 'ws-1' as WorkspaceId;
const USER   = 'usr-1';
const LAYOUT = 'lyt-1';

const VALID_BODY: CreateLayoutBody = {
  name:       'My Layout',
  config:     { widgets: [{ key: 'team_kpis', position: { col: 0, row: 0, w: 12, h: 4 }, visible: true }] },
  is_default: false,
};

// ---------------------------------------------------------------------------
// Plan gate: write operations blocked for free / starter
// ---------------------------------------------------------------------------

describe('LayoutsService plan gate — write operations', () => {
  it.each([['free'], ['starter']] as const)(
    'create() throws FEATURE_NOT_IN_PLAN for plan=%s',
    async (plan) => {
      const svc = makeService(plan);
      await expect(svc.create(WS, USER, VALID_BODY)).rejects.toMatchObject({
        code: 'FEATURE_NOT_IN_PLAN',
      });
    },
  );

  it.each([['free'], ['starter']] as const)(
    'update() throws FEATURE_NOT_IN_PLAN for plan=%s',
    async (plan) => {
      const svc = makeService(plan);
      await expect(svc.update(WS, USER, LAYOUT, { name: 'New Name' })).rejects.toMatchObject({
        code: 'FEATURE_NOT_IN_PLAN',
      });
    },
  );

  it.each([['free'], ['starter']] as const)(
    'delete() throws FEATURE_NOT_IN_PLAN for plan=%s',
    async (plan) => {
      const svc = makeService(plan);
      await expect(svc.delete(WS, USER, LAYOUT)).rejects.toMatchObject({
        code: 'FEATURE_NOT_IN_PLAN',
      });
    },
  );

  it.each([['free'], ['starter']] as const)(
    'setDefault() throws FEATURE_NOT_IN_PLAN for plan=%s',
    async (plan) => {
      const svc = makeService(plan);
      await expect(svc.setDefault(WS, USER, LAYOUT)).rejects.toMatchObject({
        code: 'FEATURE_NOT_IN_PLAN',
      });
    },
  );
});

// ---------------------------------------------------------------------------
// Plan gate: write operations succeed for growth
// ---------------------------------------------------------------------------

describe('LayoutsService plan gate — growth plan succeeds', () => {
  it('create() succeeds on growth', async () => {
    const svc = makeService('growth');
    await expect(svc.create(WS, USER, VALID_BODY)).resolves.toMatchObject({ id: 'lyt-1' });
  });

  it('update() succeeds on growth', async () => {
    const svc = makeService('growth');
    await expect(svc.update(WS, USER, LAYOUT, { name: 'New' })).resolves.toMatchObject({ id: 'lyt-1' });
  });

  it('delete() succeeds on growth', async () => {
    const svc = makeService('growth');
    await expect(svc.delete(WS, USER, LAYOUT)).resolves.toBeUndefined();
  });

  it('setDefault() succeeds on growth', async () => {
    const svc = makeService('growth');
    await expect(svc.setDefault(WS, USER, LAYOUT)).resolves.toMatchObject({ is_default: true });
  });
});

// ---------------------------------------------------------------------------
// GET is allowed on all plans
// ---------------------------------------------------------------------------

describe('LayoutsService plan gate — list() allowed on all plans', () => {
  it.each([['free'], ['starter'], ['growth']] as const)(
    'list() resolves on plan=%s',
    async (plan) => {
      const svc = makeService(plan);
      const result = await svc.list(WS, USER);
      expect(result.layouts).toHaveLength(1);
      expect(result.plan_eligible).toBe(plan === 'growth');
    },
  );
});

// ---------------------------------------------------------------------------
// Ownership check: non-owner gets LAYOUT_NOT_FOUND (404 prevents enumeration)
// ---------------------------------------------------------------------------

describe('LayoutsService ownership guard', () => {
  it('update() returns LAYOUT_NOT_FOUND when caller does not own the layout', async () => {
    const svc = makeService('growth', {
      findById: async () => ({
        id: 'lyt-1',
        workspace_id: WS,
        user_id: 'other-user', // different user
        name: 'Layout',
        config: VALID_BODY.config,
        is_default: false,
        created_at: new Date(),
        updated_at: new Date(),
      } as LayoutRow),
    });
    await expect(svc.update(WS, 'my-user-id', LAYOUT, { name: 'Renamed' })).rejects.toMatchObject({
      code: 'LAYOUT_NOT_FOUND',
    });
  });

  it('delete() returns LAYOUT_NOT_FOUND when layout does not exist', async () => {
    const svc = makeService('growth', {
      findById: async () => null,
    });
    await expect(svc.delete(WS, USER, 'missing-layout')).rejects.toMatchObject({
      code: 'LAYOUT_NOT_FOUND',
    });
  });
});
