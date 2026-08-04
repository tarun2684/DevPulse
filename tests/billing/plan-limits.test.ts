/**
 * PlanLimitCheckService — release-blocking test suite (Module 12.1).
 *
 * Verifies that:
 *   1. checkDeveloperLimit: returns allowed/current/limit correctly.
 *   2. assertDeveloperLimit: throws PLAN_LIMIT_DEVELOPERS with structured
 *      details { current, limit, upgradeTo } when at/over limit.
 *   3. checkRepositoryLimit: returns allowed/current/limit correctly.
 *   4. assertRepositoryLimit: throws PLAN_LIMIT_REPOS when at/over limit.
 *   5. Unlimited plans (-1): always allowed, limit returned as null.
 *   6. Error details include upgradeTo tier.
 *
 * MUST pass 100% before any release.
 *
 * Rules §14.4 — fakes for all external dependencies.
 * Rules §14.5 — no DB mocking; fakes implement the same interface.
 */

import { describe, it, expect } from 'vitest';
import { AppError }               from '../../src/shared/errors/codes.js';
import { StubPlanResolver }       from '../../src/shared/billing/plan-limits.js';
import { PlanLimitCheckService }  from '../../src/modules/billing/plan-limit-check.service.js';
import type { WorkspaceId }       from '../../src/shared/types/branded.js';
import type { MembershipsRepository } from '../../src/modules/memberships/memberships.repository.js';
import type { RepositoriesRepository } from '../../src/modules/repositories/repositories.repository.js';

// ---------------------------------------------------------------------------
// Fakes
// ---------------------------------------------------------------------------

const FAKE_WS = '00000000-0000-0000-0000-000000000001' as WorkspaceId;

/** Fake MembershipsRepository — only implements countCommittedSeats. */
function makeMembershipsRepo(committedSeats: number): Pick<MembershipsRepository, 'countCommittedSeats'> {
  return {
    countCommittedSeats: async (_workspaceId: WorkspaceId) => committedSeats,
  } as Pick<MembershipsRepository, 'countCommittedSeats'>;
}

/** Fake RepositoriesRepository — only implements countMonitored. */
function makeReposRepo(monitored: number): Pick<RepositoriesRepository, 'countMonitored'> {
  return {
    countMonitored: async (_workspaceId: WorkspaceId) => monitored,
  } as Pick<RepositoriesRepository, 'countMonitored'>;
}

function makeService(
  plan: 'free' | 'starter' | 'growth',
  seats: number,
  repos: number,
): PlanLimitCheckService {
  return new PlanLimitCheckService(
    new StubPlanResolver(plan),
    makeMembershipsRepo(seats) as MembershipsRepository,
    makeReposRepo(repos) as RepositoriesRepository,
  );
}

// ---------------------------------------------------------------------------
// checkDeveloperLimit
// ---------------------------------------------------------------------------

describe('PlanLimitCheckService.checkDeveloperLimit', () => {
  it('free plan at 2/3 seats → allowed=true, current=2, limit=3', async () => {
    const svc = makeService('free', 2, 0);
    const result = await svc.checkDeveloperLimit(FAKE_WS);
    expect(result).toEqual({ allowed: true, current: 2, limit: 3 });
  });

  it('free plan at 3/3 seats → allowed=false, current=3, limit=3', async () => {
    const svc = makeService('free', 3, 0);
    const result = await svc.checkDeveloperLimit(FAKE_WS);
    expect(result).toEqual({ allowed: false, current: 3, limit: 3 });
  });

  it('starter plan at 9/10 seats → allowed=true, current=9, limit=10', async () => {
    const svc = makeService('starter', 9, 0);
    const result = await svc.checkDeveloperLimit(FAKE_WS);
    expect(result).toEqual({ allowed: true, current: 9, limit: 10 });
  });

  it('starter plan at 10/10 seats → allowed=false, current=10, limit=10', async () => {
    const svc = makeService('starter', 10, 0);
    const result = await svc.checkDeveloperLimit(FAKE_WS);
    expect(result).toEqual({ allowed: false, current: 10, limit: 10 });
  });

  it('growth plan at 20 seats → allowed=true, limit=20 (growth is max tier, not unlimited)', async () => {
    const svc = makeService('growth', 20, 0);
    const result = await svc.checkDeveloperLimit(FAKE_WS);
    // growth maxDevelopers = 20 (-1 would mean unlimited; growth is 20 per spec)
    expect(result.allowed).toBe(false);
    expect(result.current).toBe(20);
    expect(result.limit).toBe(20);
  });

  it('growth plan at 19 seats → allowed=true', async () => {
    const svc = makeService('growth', 19, 0);
    const result = await svc.checkDeveloperLimit(FAKE_WS);
    expect(result.allowed).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// assertDeveloperLimit — throwing variant
// ---------------------------------------------------------------------------

describe('PlanLimitCheckService.assertDeveloperLimit', () => {
  it('free plan at limit throws PLAN_LIMIT_DEVELOPERS with upgradeTo=starter', async () => {
    const svc = makeService('free', 3, 0);
    await expect(svc.assertDeveloperLimit(FAKE_WS))
      .rejects
      .toMatchObject({
        code:    'PLAN_LIMIT_DEVELOPERS',
        status:  403,
        details: { current: 3, limit: 3, upgradeTo: 'starter' },
      });
  });

  it('starter plan at limit throws PLAN_LIMIT_DEVELOPERS with upgradeTo=growth', async () => {
    const svc = makeService('starter', 10, 0);
    await expect(svc.assertDeveloperLimit(FAKE_WS))
      .rejects
      .toMatchObject({
        code:    'PLAN_LIMIT_DEVELOPERS',
        details: { current: 10, limit: 10, upgradeTo: 'growth' },
      });
  });

  it('free plan below limit does NOT throw', async () => {
    const svc = makeService('free', 2, 0);
    await expect(svc.assertDeveloperLimit(FAKE_WS)).resolves.toBeUndefined();
  });

  it('thrown error is AppError instance', async () => {
    const svc = makeService('free', 3, 0);
    let caught: unknown;
    try {
      await svc.assertDeveloperLimit(FAKE_WS);
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(AppError);
  });
});

// ---------------------------------------------------------------------------
// checkRepositoryLimit
// ---------------------------------------------------------------------------

describe('PlanLimitCheckService.checkRepositoryLimit', () => {
  it('free plan at 0/1 repos → allowed=true, current=0, limit=1', async () => {
    const svc = makeService('free', 0, 0);
    const result = await svc.checkRepositoryLimit(FAKE_WS);
    expect(result).toEqual({ allowed: true, current: 0, limit: 1 });
  });

  it('free plan at 1/1 repos → allowed=false, current=1, limit=1', async () => {
    const svc = makeService('free', 0, 1);
    const result = await svc.checkRepositoryLimit(FAKE_WS);
    expect(result).toEqual({ allowed: false, current: 1, limit: 1 });
  });

  it('starter plan → allowed=true, limit=null (unlimited)', async () => {
    const svc = makeService('starter', 0, 50);
    const result = await svc.checkRepositoryLimit(FAKE_WS);
    expect(result).toEqual({ allowed: true, current: 50, limit: null });
  });

  it('growth plan → allowed=true, limit=null (unlimited)', async () => {
    const svc = makeService('growth', 0, 200);
    const result = await svc.checkRepositoryLimit(FAKE_WS);
    expect(result).toEqual({ allowed: true, current: 200, limit: null });
  });
});

// ---------------------------------------------------------------------------
// assertRepositoryLimit — throwing variant
// ---------------------------------------------------------------------------

describe('PlanLimitCheckService.assertRepositoryLimit', () => {
  it('free plan at repo limit throws PLAN_LIMIT_REPOS with upgradeTo=starter', async () => {
    const svc = makeService('free', 0, 1);
    await expect(svc.assertRepositoryLimit(FAKE_WS))
      .rejects
      .toMatchObject({
        code:    'PLAN_LIMIT_REPOS',
        status:  403,
        details: { current: 1, limit: 1, upgradeTo: 'starter' },
      });
  });

  it('free plan below limit does NOT throw', async () => {
    const svc = makeService('free', 0, 0);
    await expect(svc.assertRepositoryLimit(FAKE_WS)).resolves.toBeUndefined();
  });

  it('starter plan never throws (unlimited)', async () => {
    const svc = makeService('starter', 0, 9999);
    await expect(svc.assertRepositoryLimit(FAKE_WS)).resolves.toBeUndefined();
  });

  it('growth plan never throws (unlimited)', async () => {
    const svc = makeService('growth', 0, 9999);
    await expect(svc.assertRepositoryLimit(FAKE_WS)).resolves.toBeUndefined();
  });
});
