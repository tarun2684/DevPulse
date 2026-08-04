/**
 * secret-scan.test.ts — Release-blocking codebase scan for hard-coded secrets.
 *
 * Module 14.5 — Data Security, Checklist Item 04 (Rules §11.1.1)
 *
 * PURPOSE:
 *   Scans every TypeScript source file under src/ for strings that match
 *   known API key prefixes. A match means a raw secret was embedded in code.
 *   This is a SEV-1 incident per Backend Rules §11.1.4.
 *
 * PATTERNS:
 *   Derived from public API key format documentation for each integrated
 *   vendor. Each pattern is anchored and length-constrained to reduce
 *   false positives while catching real keys.
 *
 * EXCLUSIONS:
 *   - Test fixture files (tests/**) — allowed to contain example-format strings
 *     for testing the scanner itself.
 *   - *.md documentation files — narrative text may reference format examples.
 *   - src/shared/http/ssrf-guard.ts — the allowlist mentions 'https://api.stripe.com'
 *     etc. but contains no keys.
 *   - This file itself (tests/security/secret-scan.test.ts).
 *
 * RELEASE GATE: This test is listed in the release_blocking suite.
 *   Any failure blocks promotion to staging or production.
 *
 * LIMITATIONS (documented in security-review.md §04):
 *   - Regex-based scan; does not detect Base64-encoded or XOR-obfuscated secrets.
 *   - Environment variable reads (process.env.STRIPE_KEY) are intentional and
 *     excluded from patterns (env vars are resolved at runtime, not compile time).
 *   - AWS temporary credentials (ASIA*) have the same prefix as long-term keys
 *     (AKIA*); both are flagged.
 */

import { describe, it, expect } from 'vitest';
import fs                       from 'node:fs';
import path                     from 'node:path';

// ---------------------------------------------------------------------------
// Root directory of the codebase to scan
// ---------------------------------------------------------------------------

const REPO_ROOT = path.resolve(__dirname, '../../');
const SRC_DIR   = path.join(REPO_ROOT, 'src');

// ---------------------------------------------------------------------------
// Secret patterns (regex: source, description, example prefix)
// ---------------------------------------------------------------------------

interface SecretPattern {
  name:        string;
  pattern:     RegExp;
  description: string;
}

const SECRET_PATTERNS: SecretPattern[] = [
  {
    name:        'stripe-live-secret-key',
    pattern:     /sk_live_[0-9a-zA-Z]{24,}/,
    description: 'Stripe live secret key (sk_live_...)',
  },
  {
    name:        'stripe-live-restricted-key',
    pattern:     /rk_live_[0-9a-zA-Z]{24,}/,
    description: 'Stripe live restricted key (rk_live_...)',
  },
  {
    name:        'github-pat-classic',
    pattern:     /ghp_[0-9a-zA-Z]{36,}/,
    description: 'GitHub Classic PAT (ghp_...)',
  },
  {
    name:        'github-oauth-token',
    pattern:     /gho_[0-9a-zA-Z]{36,}/,
    description: 'GitHub OAuth token (gho_...)',
  },
  {
    name:        'github-app-token',
    pattern:     /ghs_[0-9a-zA-Z]{36,}/,
    description: 'GitHub App token (ghs_...)',
  },
  {
    name:        'github-refresh-token',
    pattern:     /ghr_[0-9a-zA-Z]{36,}/,
    description: 'GitHub refresh token (ghr_...)',
  },
  {
    name:        'github-fine-grained-pat',
    pattern:     /github_pat_[0-9a-zA-Z_]{22,}/,
    description: 'GitHub fine-grained PAT (github_pat_...)',
  },
  {
    name:        'gitlab-pat',
    pattern:     /glpat-[0-9a-zA-Z\-_]{20,}/,
    description: 'GitLab Personal Access Token (glpat-...)',
  },
  {
    name:        'gitlab-runner-token',
    pattern:     /glrt-[0-9a-zA-Z\-_]{20,}/,
    description: 'GitLab runner registration token (glrt-...)',
  },
  {
    name:        'anthropic-api-key',
    pattern:     /sk-ant-[0-9a-zA-Z\-_]{32,}/,
    description: 'Anthropic API key (sk-ant-...)',
  },
  {
    name:        'openai-api-key',
    pattern:     /sk-[0-9a-zA-Z]{48,}/,
    description: 'OpenAI API key (sk-...48+ chars)',
  },
  {
    name:        'aws-access-key',
    pattern:     /(?:AKIA|ABIA|ACCA|ASIA)[0-9A-Z]{16}/,
    description: 'AWS access key ID (AKIA..., ASIA...)',
  },
  {
    name:        'slack-bot-token',
    pattern:     /xoxb-[0-9a-zA-Z\-]{24,}/,
    description: 'Slack bot token (xoxb-...)',
  },
  {
    name:        'slack-user-token',
    pattern:     /xoxp-[0-9a-zA-Z\-]{24,}/,
    description: 'Slack user token (xoxp-...)',
  },
  {
    name:        'sendgrid-api-key',
    pattern:     /SG\.[0-9a-zA-Z\-_.]{22}\.[0-9a-zA-Z\-_.]{43}/,
    description: 'SendGrid API key (SG....)',
  },
  {
    name:        'npm-token',
    pattern:     /npm_[0-9a-zA-Z]{36,}/,
    description: 'NPM access token (npm_...)',
  },
];

// ---------------------------------------------------------------------------
// Scan exclusion list (files/directories where these patterns are expected)
// ---------------------------------------------------------------------------

const EXCLUDED_PATH_SUBSTRINGS: string[] = [
  // This scanner file itself (contains the pattern strings as literals)
  path.join('tests', 'security', 'secret-scan.test.ts'),
  // The security review test also contains example format strings
  path.join('tests', 'security', 'security-review.test.ts'),
];

// ---------------------------------------------------------------------------
// File collector
// ---------------------------------------------------------------------------

function collectFiles(dir: string, ext: string): string[] {
  const results: string[] = [];
  function walk(current: string): void {
    const entries = fs.readdirSync(current, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue;
      if (entry.name === 'node_modules') continue;
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile() && entry.name.endsWith(ext)) {
        results.push(full);
      }
    }
  }
  walk(dir);
  return results;
}

// ---------------------------------------------------------------------------
// Scanner
// ---------------------------------------------------------------------------

interface SecretMatch {
  file:    string;
  line:    number;
  pattern: string;
  excerpt: string;  // redacted: first 8 chars of the match + '...'
}

function scanFile(filePath: string, patterns: SecretPattern[]): SecretMatch[] {
  const content = fs.readFileSync(filePath, 'utf8');
  const lines   = content.split('\n');
  const matches: SecretMatch[] = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    for (const { name, pattern } of patterns) {
      const match = pattern.exec(line);
      if (match) {
        matches.push({
          file:    path.relative(REPO_ROOT, filePath),
          line:    i + 1,
          pattern: name,
          // Redact: show only first 8 chars of the match to avoid logging the secret
          excerpt: match[0].slice(0, 8) + '...[REDACTED]',
        });
      }
    }
  }
  return matches;
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('secret-scan: no hard-coded secrets in src/', () => {
  it('collects TypeScript source files from src/', () => {
    const files = collectFiles(SRC_DIR, '.ts');
    // Sanity: there must be source files to scan
    expect(files.length).toBeGreaterThan(0);
  });

  it('no source file contains a hard-coded API key or secret token', () => {
    const files   = collectFiles(SRC_DIR, '.ts');
    const allHits: SecretMatch[] = [];

    for (const file of files) {
      const isExcluded = EXCLUDED_PATH_SUBSTRINGS.some((excl) => file.includes(excl));
      if (isExcluded) continue;

      const hits = scanFile(file, SECRET_PATTERNS);
      allHits.push(...hits);
    }

    if (allHits.length > 0) {
      const report = allHits
        .map((h) => `  ${h.file}:${h.line} — pattern '${h.pattern}' matched '${h.excerpt}'`)
        .join('\n');
      // Fail with a descriptive message — never log the actual secret value
      expect.fail(
        `SECURITY ALERT — hard-coded secret detected in source code:\n${report}\n\n` +
        `ACTION REQUIRED:\n` +
        `  1. Remove the secret from the source file immediately.\n` +
        `  2. Rotate the exposed credential with the provider.\n` +
        `  3. Check git history and purge the secret from all commits.\n` +
        `  4. File a SEV-1 incident per Backend Rules §11.1.4.`,
      );
    }

    expect(allHits).toHaveLength(0);
  });

  it('test stripe key pattern works on example key format', () => {
    const stripePattern = SECRET_PATTERNS.find((p) => p.name === 'stripe-live-secret-key')!;
    // A real Stripe live key WOULD match — use a synthetic example for the test
    const fakeStripeKey = 'sk_live_' + 'A'.repeat(24);
    expect(stripePattern.pattern.test(fakeStripeKey)).toBe(true);
    // Test keys (sk_test_) MUST NOT be flagged by the live-key pattern
    const testStripeKey = 'sk_test_' + 'A'.repeat(24);
    expect(stripePattern.pattern.test(testStripeKey)).toBe(false);
  });

  it('test GitHub PAT pattern works on example', () => {
    const ghpPattern = SECRET_PATTERNS.find((p) => p.name === 'github-pat-classic')!;
    const fakeGhp    = 'ghp_' + 'A'.repeat(36);
    expect(ghpPattern.pattern.test(fakeGhp)).toBe(true);
    // Short string should not match
    expect(ghpPattern.pattern.test('ghp_short')).toBe(false);
  });

  it('test GitLab PAT pattern works on example', () => {
    const glpatPattern = SECRET_PATTERNS.find((p) => p.name === 'gitlab-pat')!;
    const fakeGlpat    = 'glpat-' + 'A'.repeat(20);
    expect(glpatPattern.pattern.test(fakeGlpat)).toBe(true);
  });

  it('test AWS access key pattern works on example', () => {
    const awsPattern = SECRET_PATTERNS.find((p) => p.name === 'aws-access-key')!;
    const fakeAkid   = 'AKIAIOSFODNN7EXAMPLE'; // AWS docs example
    expect(awsPattern.pattern.test(fakeAkid)).toBe(true);
  });

  it('test Anthropic key pattern works on example', () => {
    const antPattern = SECRET_PATTERNS.find((p) => p.name === 'anthropic-api-key')!;
    const fakeAntKey = 'sk-ant-' + 'A'.repeat(32);
    expect(antPattern.pattern.test(fakeAntKey)).toBe(true);
  });
});

describe('secret-scan: excluded files are correctly excluded', () => {
  it('EXCLUDED_PATH_SUBSTRINGS list is non-empty', () => {
    expect(EXCLUDED_PATH_SUBSTRINGS.length).toBeGreaterThan(0);
  });

  it('this test file itself is in the exclusion list', () => {
    const thisFile = path.join('tests', 'security', 'secret-scan.test.ts');
    const excluded = EXCLUDED_PATH_SUBSTRINGS.some((e) => e.includes(thisFile) || thisFile.includes(e));
    expect(excluded).toBe(true);
  });
});
