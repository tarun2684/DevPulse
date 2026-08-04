/**
 * Data privacy filters test suite — PRD Module 1.8.
 *
 * Uses in-memory fakes (Rules §14.4 — prefer fakes over mocks).
 *
 * Test areas:
 *   1. matchGlob() — glob pattern matching for path rules
 *   2. ExclusionMatcher
 *        — path exclusions (exact filename, glob patterns, directory patterns)
 *        — extension exclusions (case-insensitive)
 *        — min_lines threshold (default 1, custom threshold)
 *        — application order: path/ext first, then min_lines on remaining
 *        — all files excluded → commit excluded
 *        — no rules → include everything
 *   3. ExclusionRulesService.create()
 *        — happy path (path, extension, min_lines)
 *        — min_lines conflict → EXCLUSION_RULE_CONFLICT
 *        — audit event written
 *   4. ExclusionRulesService.list()
 *        — all rules
 *        — filtered by type, scope, repository_id
 *   5. ExclusionRulesService.delete()
 *        — happy path + audit
 *        — not-found → EXCLUSION_RULE_NOT_FOUND
 *   6. ExclusionRulesService.getEffectiveRules()
 *        — returns global + per-repo rules
 *        — does not return rules for other repos
 *   7. Error code HTTP statuses
 */

import { describe, it, expect, beforeEach } from 'vitest';
import { matchGlob, ExclusionMatcher }       from '../../src/modules/exclusion-rules/exclusion-rules.matcher.js';
import { AppError }                           from '../../src/shared/errors/codes.js';
import { ExclusionRulesService }             from '../../src/modules/exclusion-rules/exclusion-rules.service.js';
import type { ExclusionRulesRepository, ExclusionRuleRow, ExclusionRuleId } from '../../src/modules/exclusion-rules/exclusion-rules.repository.js';
import type { AuditRepository }              from '../../src/modules/audit/audit.repository.js';
import type { WorkspaceId, UserId }          from '../../src/shared/types/branded.js';
import { CreateExclusionRuleBodySchema }     from '../../src/modules/exclusion-rules/exclusion-rules.schemas.js';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const mkWsId   = (n: number) => `ws-${n}`    as WorkspaceId;
const mkUid    = (n: number) => `user-${n}`  as UserId;
const mkRuleId = (n: number) => `rule-${n}`  as ExclusionRuleId;

function makeRule(overrides: Partial<ExclusionRuleRow> = {}): ExclusionRuleRow {
  return {
    id:            mkRuleId(1),
    workspace_id:  mkWsId(1),
    repository_id: null,
    type:          'path',
    value:         'package-lock.json',
    description:   null,
    created_by:    mkUid(1),
    created_at:    new Date(),
    ...overrides,
  };
}

function makeFile(filename: string, additions = 5, deletions = 3) {
  return { filename, additions, deletions };
}

// ---------------------------------------------------------------------------
// Fakes
// ---------------------------------------------------------------------------

class FakeExclusionRulesRepository implements Partial<ExclusionRulesRepository> {
  private store = new Map<string, ExclusionRuleRow>();
  public inserts: ExclusionRuleRow[] = [];
  public deletes: ExclusionRuleId[] = [];

  seed(row: ExclusionRuleRow): void { this.store.set(row.id as string, row); }

  async insert(input: Parameters<ExclusionRulesRepository['insert']>[0], _tx: unknown): Promise<ExclusionRuleRow> {
    // Simulate min_lines uniqueness conflict
    if (input.type === 'min_lines') {
      const conflict = Array.from(this.store.values()).find(
        r => r.type === 'min_lines'
          && r.workspace_id === input.workspaceId
          && r.repository_id === input.repositoryId,
      );
      if (conflict) {
        const err: unknown = new Error('dup'); (err as { code: string }).code = '23505'; throw err;
      }
    }
    const row = makeRule({
      id:            mkRuleId(this.inserts.length + 1),
      workspace_id:  input.workspaceId,
      repository_id: input.repositoryId,
      type:          input.type,
      value:         input.value,
      description:   input.description,
      created_by:    input.createdBy,
    });
    this.store.set(row.id as string, row);
    this.inserts.push(row);
    return row;
  }

  async findById(id: ExclusionRuleId): Promise<ExclusionRuleRow | null> {
    return this.store.get(id as string) ?? null;
  }

  async listForWorkspace(
    wsId: WorkspaceId,
    typeFilter: string | null,
    scopeFilter: string | null,
    repoId: string | null,
  ): Promise<ExclusionRuleRow[]> {
    return Array.from(this.store.values()).filter(r => {
      if (r.workspace_id !== wsId) return false;
      if (typeFilter && r.type !== typeFilter) return false;
      if (scopeFilter === 'global' && r.repository_id !== null) return false;
      if (scopeFilter === 'per_repo' && r.repository_id === null) return false;
      if (scopeFilter === 'per_repo' && repoId && r.repository_id !== repoId) return false;
      return true;
    });
  }

  async listEffective(wsId: WorkspaceId, repoId: string): Promise<ExclusionRuleRow[]> {
    return Array.from(this.store.values()).filter(
      r => r.workspace_id === wsId && (r.repository_id === null || r.repository_id === repoId),
    );
  }

  async delete(id: ExclusionRuleId, _wsId: WorkspaceId, _tx: unknown): Promise<ExclusionRuleRow | null> {
    this.deletes.push(id);
    const row = this.store.get(id as string);
    if (!row) return null;
    this.store.delete(id as string);
    return row;
  }
}

class FakeAuditRepository implements Partial<AuditRepository> {
  public log: unknown[] = [];
  async insert(event: unknown, _tx: unknown): Promise<void> { this.log.push(event); }
}

async function withTx<T>(fn: (tx: unknown) => Promise<T>): Promise<T> { return fn({}); }

function makeService(
  rulesRepo: FakeExclusionRulesRepository = new FakeExclusionRulesRepository(),
  auditRepo: FakeAuditRepository = new FakeAuditRepository(),
) {
  return {
    service: new ExclusionRulesService(
      rulesRepo as unknown as ExclusionRulesRepository,
      auditRepo as unknown as AuditRepository,
      withTx,
    ),
    rulesRepo, auditRepo,
  };
}

// ---------------------------------------------------------------------------
// 1. matchGlob()
// ---------------------------------------------------------------------------

describe('matchGlob()', () => {
  // Exact filename matches
  it('matches exact filename in root', () => expect(matchGlob('package-lock.json', 'package-lock.json')).toBe(true));
  it('matches exact filename in subdirectory', () => expect(matchGlob('package-lock.json', 'src/package-lock.json')).toBe(true));

  // * matches within a path segment
  it('* matches any chars in same segment', () => expect(matchGlob('*.lock', 'yarn.lock')).toBe(true));
  it('* does not cross directory boundary', () => expect(matchGlob('*.lock', 'src/yarn.lock')).toBe(false));

  // ** matches across directories
  it('**/*.lock matches at any depth', () => {
    expect(matchGlob('**/*.lock', 'yarn.lock')).toBe(true);
    expect(matchGlob('**/*.lock', 'packages/app/yarn.lock')).toBe(true);
  });

  it('**/*.generated.ts matches at any depth', () => {
    expect(matchGlob('**/*.generated.ts', 'foo.generated.ts')).toBe(true);
    expect(matchGlob('**/*.generated.ts', 'src/foo.generated.ts')).toBe(true);
    expect(matchGlob('**/*.generated.ts', 'src/components/foo.generated.ts')).toBe(true);
    expect(matchGlob('**/*.generated.ts', 'src/components/Button.tsx')).toBe(false);
  });

  it('dist/** matches any file under dist/', () => {
    expect(matchGlob('dist/**', 'dist/index.js')).toBe(true);
    expect(matchGlob('dist/**', 'dist/assets/main.css')).toBe(true);
    expect(matchGlob('dist/**', 'src/index.js')).toBe(false);
  });

  // Case-insensitivity
  it('is case-insensitive', () => {
    expect(matchGlob('PACKAGE-LOCK.JSON', 'package-lock.json')).toBe(true);
    expect(matchGlob('*.LOCK', 'yarn.lock')).toBe(true);
  });

  // Literal dots
  it('treats . in pattern as literal dot', () => {
    expect(matchGlob('*.min.js', 'jquery.min.js')).toBe(true);
    expect(matchGlob('*.min.js', 'jquery-min-js')).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// 2. ExclusionMatcher
// ---------------------------------------------------------------------------

describe('ExclusionMatcher — no rules', () => {
  const matcher = new ExclusionMatcher([]);

  it('includes all files', () => {
    const decision = matcher.applyToCommit({ files: [makeFile('src/index.ts')] });
    expect(decision.exclude).toBe(false);
    expect(decision.included_files).toHaveLength(1);
  });

  it('uses default min_lines of 1', () => {
    expect(matcher.effectiveMinLines).toBe(1);
  });

  it('excludes commit with 0 lines changed (even without rules)', () => {
    const decision = matcher.applyToCommit({ files: [makeFile('src/empty.ts', 0, 0)] });
    expect(decision.exclude).toBe(true);
    expect(decision.reason).toContain('min_lines');
  });
});

describe('ExclusionMatcher — path rules', () => {
  it('excludes a file matching exact filename pattern', () => {
    const matcher = new ExclusionMatcher([makeRule({ type: 'path', value: 'package-lock.json' })]);
    const decision = matcher.applyToCommit({
      files: [makeFile('package-lock.json'), makeFile('src/index.ts')],
    });
    expect(decision.excluded_files.map(f => f.filename)).toContain('package-lock.json');
    expect(decision.included_files.map(f => f.filename)).toContain('src/index.ts');
  });

  it('excludes files matching a glob pattern at any depth', () => {
    const matcher = new ExclusionMatcher([makeRule({ type: 'path', value: '**/*.generated.ts' })]);
    const decision = matcher.applyToCommit({
      files: [makeFile('src/api.generated.ts'), makeFile('src/user.ts')],
    });
    expect(decision.excluded_files.map(f => f.filename)).toContain('src/api.generated.ts');
    expect(decision.included_files.map(f => f.filename)).toContain('src/user.ts');
  });

  it('excludes all files in a directory', () => {
    const matcher = new ExclusionMatcher([makeRule({ type: 'path', value: 'dist/**' })]);
    const decision = matcher.applyToCommit({
      files: [makeFile('dist/index.js'), makeFile('dist/styles.css'), makeFile('src/app.ts')],
    });
    expect(decision.excluded_files).toHaveLength(2);
    expect(decision.included_files).toHaveLength(1);
  });

  it('excludes commit when all files match path rules', () => {
    const matcher = new ExclusionMatcher([makeRule({ type: 'path', value: 'package-lock.json' })]);
    const decision = matcher.applyToCommit({ files: [makeFile('package-lock.json')] });
    expect(decision.exclude).toBe(true);
    expect(decision.reason).toContain('All');
  });
});

describe('ExclusionMatcher — extension rules', () => {
  it('excludes files matching a given extension (case-insensitive)', () => {
    const matcher = new ExclusionMatcher([makeRule({ type: 'extension', value: '.lock' })]);
    const decision = matcher.applyToCommit({
      files: [makeFile('yarn.LOCK'), makeFile('package.json')],
    });
    expect(decision.excluded_files.map(f => f.filename)).toContain('yarn.LOCK');
    expect(decision.included_files.map(f => f.filename)).toContain('package.json');
  });

  it('does not match partial extension overlap', () => {
    const matcher = new ExclusionMatcher([makeRule({ type: 'extension', value: '.js' })]);
    const decision = matcher.applyToCommit({ files: [makeFile('app.min.js'), makeFile('app.ts')] });
    // app.min.js ends with .js so it should be excluded
    expect(decision.excluded_files.map(f => f.filename)).toContain('app.min.js');
  });
});

describe('ExclusionMatcher — min_lines threshold', () => {
  it('excludes commit when effective lines < threshold', () => {
    const matcher = new ExclusionMatcher([makeRule({ type: 'min_lines', value: '10' })]);
    const decision = matcher.applyToCommit({
      files: [makeFile('src/fix.ts', 3, 2)], // 5 total lines < 10
    });
    expect(decision.exclude).toBe(true);
    expect(decision.reason).toContain('min_lines');
    expect(decision.effective_lines).toBe(5);
  });

  it('includes commit when effective lines >= threshold', () => {
    const matcher = new ExclusionMatcher([makeRule({ type: 'min_lines', value: '5' })]);
    const decision = matcher.applyToCommit({
      files: [makeFile('src/feature.ts', 10, 5)], // 15 lines >= 5
    });
    expect(decision.exclude).toBe(false);
  });

  it('applies min_lines AFTER file exclusions (on remaining files only)', () => {
    const rules = [
      makeRule({ id: mkRuleId(1), type: 'path', value: 'package-lock.json' }),
      makeRule({ id: mkRuleId(2), type: 'min_lines', value: '5' }),
    ];
    const matcher = new ExclusionMatcher(rules);
    const decision = matcher.applyToCommit({
      files: [
        makeFile('package-lock.json', 1000, 0), // excluded by path rule (not counted)
        makeFile('src/fix.ts', 2, 1),            // 3 lines — remaining
      ],
    });
    // After excluding package-lock.json: 3 effective lines < 5 threshold → excluded
    expect(decision.exclude).toBe(true);
    expect(decision.effective_lines).toBe(3);
  });

  it('includes when remaining lines meet threshold after file exclusion', () => {
    const rules = [
      makeRule({ id: mkRuleId(1), type: 'path', value: 'package-lock.json' }),
      makeRule({ id: mkRuleId(2), type: 'min_lines', value: '5' }),
    ];
    const matcher = new ExclusionMatcher(rules);
    const decision = matcher.applyToCommit({
      files: [
        makeFile('package-lock.json', 1000, 0),
        makeFile('src/feature.ts', 20, 5), // 25 lines remaining >= 5
      ],
    });
    expect(decision.exclude).toBe(false);
    expect(decision.effective_lines).toBe(25);
  });
});

describe('ExclusionMatcher — multiple rule types', () => {
  it('combines path, extension, and min_lines rules correctly', () => {
    const rules = [
      makeRule({ id: mkRuleId(1), type: 'path', value: 'dist/**' }),
      makeRule({ id: mkRuleId(2), type: 'extension', value: '.pb.go' }),
      makeRule({ id: mkRuleId(3), type: 'min_lines', value: '10' }),
    ];
    const matcher = new ExclusionMatcher(rules);
    const decision = matcher.applyToCommit({
      files: [
        makeFile('dist/bundle.js', 500, 0),     // excluded: dist/**
        makeFile('api/user.pb.go', 50, 10),      // excluded: .pb.go
        makeFile('src/handler.go', 6, 4),         // included: 10 lines = threshold
      ],
    });
    expect(decision.excluded_files).toHaveLength(2);
    expect(decision.included_files).toHaveLength(1);
    expect(decision.effective_lines).toBe(10);
    expect(decision.exclude).toBe(false); // exactly at threshold
  });
});

// ---------------------------------------------------------------------------
// 3. ExclusionRulesService — create
// ---------------------------------------------------------------------------

describe('ExclusionRulesService.create()', () => {
  it('creates a path rule and writes audit event', async () => {
    const { service, rulesRepo, auditRepo } = makeService();
    const result = await service.create(mkWsId(1), mkUid(1), { type: 'path', value: '**/*.lock' });
    expect(result.type).toBe('path');
    expect(result.scope).toBe('global');
    expect(rulesRepo.inserts).toHaveLength(1);
    expect(auditRepo.log.find((e: any) => e.actionType === 'exclusion_rule.created')).toBeDefined();
  });

  it('creates an extension rule', async () => {
    const { service } = makeService();
    const result = await service.create(mkWsId(1), mkUid(1), { type: 'extension', value: '.lock' });
    expect(result.type).toBe('extension');
    expect(result.value).toBe('.lock');
  });

  it('creates a per-repo min_lines rule', async () => {
    const { service } = makeService();
    const result = await service.create(mkWsId(1), mkUid(1), {
      type: 'min_lines', value: '5', repository_id: 'repo-uuid-here',
    });
    expect(result.scope).toBe('per_repo');
    expect(result.repository_id).toBe('repo-uuid-here');
  });

  it('throws EXCLUSION_RULE_CONFLICT for duplicate min_lines on same scope', async () => {
    const { service } = makeService();
    await service.create(mkWsId(1), mkUid(1), { type: 'min_lines', value: '5' });
    await expect(service.create(mkWsId(1), mkUid(1), { type: 'min_lines', value: '10' }))
      .rejects.toMatchObject({ code: 'EXCLUSION_RULE_CONFLICT' });
  });

  it('allows two min_lines rules with different scopes (global vs per-repo)', async () => {
    const { service } = makeService();
    await expect(service.create(mkWsId(1), mkUid(1), { type: 'min_lines', value: '5' })).resolves.toBeDefined();
    await expect(service.create(mkWsId(1), mkUid(1), { type: 'min_lines', value: '10', repository_id: 'repo-1' })).resolves.toBeDefined();
  });
});

// ---------------------------------------------------------------------------
// 4. list + getEffectiveRules
// ---------------------------------------------------------------------------

describe('ExclusionRulesService.list()', () => {
  it('returns all rules when no filter', async () => {
    const { service, rulesRepo } = makeService();
    rulesRepo.seed(makeRule({ id: mkRuleId(1), type: 'path' }));
    rulesRepo.seed(makeRule({ id: mkRuleId(2), type: 'extension', value: '.lock' }));
    const items = await service.list(mkWsId(1), {});
    expect(items).toHaveLength(2);
  });

  it('filters by type', async () => {
    const { service, rulesRepo } = makeService();
    rulesRepo.seed(makeRule({ id: mkRuleId(1), type: 'path' }));
    rulesRepo.seed(makeRule({ id: mkRuleId(2), type: 'extension', value: '.lock' }));
    const items = await service.list(mkWsId(1), { type: 'path' });
    expect(items).toHaveLength(1);
    expect(items[0]?.type).toBe('path');
  });

  it('filters by scope=global', async () => {
    const { service, rulesRepo } = makeService();
    rulesRepo.seed(makeRule({ id: mkRuleId(1), repository_id: null }));           // global
    rulesRepo.seed(makeRule({ id: mkRuleId(2), repository_id: 'repo-1' }));       // per-repo
    const items = await service.list(mkWsId(1), { scope: 'global' });
    expect(items).toHaveLength(1);
    expect(items[0]?.scope).toBe('global');
  });
});

describe('ExclusionRulesService.getEffectiveRules()', () => {
  it('returns global + per-repo rules for the specified repo', async () => {
    const { service, rulesRepo } = makeService();
    rulesRepo.seed(makeRule({ id: mkRuleId(1), repository_id: null }));            // global
    rulesRepo.seed(makeRule({ id: mkRuleId(2), repository_id: 'repo-A' }));       // for repo-A
    rulesRepo.seed(makeRule({ id: mkRuleId(3), repository_id: 'repo-B' }));       // for repo-B (should not appear)

    const rules = await service.getEffectiveRules(mkWsId(1), 'repo-A');
    const ids   = rules.map(r => r.id as string);
    expect(ids).toContain(mkRuleId(1) as string);  // global included
    expect(ids).toContain(mkRuleId(2) as string);  // repo-A included
    expect(ids).not.toContain(mkRuleId(3) as string); // repo-B excluded
  });
});

// ---------------------------------------------------------------------------
// 5. delete
// ---------------------------------------------------------------------------

describe('ExclusionRulesService.delete()', () => {
  it('deletes a rule and writes audit event', async () => {
    const { service, rulesRepo, auditRepo } = makeService();
    rulesRepo.seed(makeRule({ id: mkRuleId(1) }));
    await service.delete(mkRuleId(1), mkWsId(1), mkUid(1));
    expect(rulesRepo.deletes).toContain(mkRuleId(1));
    expect(auditRepo.log.find((e: any) => e.actionType === 'exclusion_rule.deleted')).toBeDefined();
  });

  it('throws EXCLUSION_RULE_NOT_FOUND for unknown rule', async () => {
    const { service } = makeService();
    await expect(service.delete(mkRuleId(99), mkWsId(1), mkUid(1)))
      .rejects.toMatchObject({ code: 'EXCLUSION_RULE_NOT_FOUND' });
  });
});

// ---------------------------------------------------------------------------
// 6. Zod schema validation (representative cases)
// ---------------------------------------------------------------------------

describe('Zod schema validation — CreateExclusionRuleBody', () => {
  it('accepts valid path rule', () => {
    expect(CreateExclusionRuleBodySchema.safeParse({ type: 'path', value: '**/*.lock' }).success).toBe(true);
  });

  it('accepts valid extension rule with dot prefix', () => {
    expect(CreateExclusionRuleBodySchema.safeParse({ type: 'extension', value: '.lock' }).success).toBe(true);
  });

  it('rejects extension without dot prefix', () => {
    expect(CreateExclusionRuleBodySchema.safeParse({ type: 'extension', value: 'lock' }).success).toBe(false);
  });

  it('accepts min_lines = "1"', () => {
    expect(CreateExclusionRuleBodySchema.safeParse({ type: 'min_lines', value: '1' }).success).toBe(true);
  });

  it('rejects min_lines = "0"', () => {
    expect(CreateExclusionRuleBodySchema.safeParse({ type: 'min_lines', value: '0' }).success).toBe(false);
  });

  it('rejects min_lines = "-5"', () => {
    expect(CreateExclusionRuleBodySchema.safeParse({ type: 'min_lines', value: '-5' }).success).toBe(false);
  });

  it('rejects non-integer min_lines', () => {
    expect(CreateExclusionRuleBodySchema.safeParse({ type: 'min_lines', value: '3.5' }).success).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// 7. Error code catalogue
// ---------------------------------------------------------------------------

describe('Error code catalogue — exclusion rule codes', () => {
  it('EXCLUSION_RULE_NOT_FOUND is 404', () => expect(new AppError('EXCLUSION_RULE_NOT_FOUND').status).toBe(404));
  it('EXCLUSION_RULE_CONFLICT is 409',  () => expect(new AppError('EXCLUSION_RULE_CONFLICT').status).toBe(409));
});
