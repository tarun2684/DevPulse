# DevPulse — Security Review

| Field | Value |
|---|---|
| Document | Security Review — Module 14.5 / Phase 15 |
| Version | 1.0 |
| Release gate | YES — this document must be signed before promotion to staging or production |
| Spec references | PRD §14.5 · Backend Rules §11 · Backend Plan §21.10 |
| Migration | `0072_totp_recovery_codes` |
| Test file | `tests/security/security-review.test.ts` · `tests/security/secret-scan.test.ts` |
| Last updated | 2026-07-13 |

---

## Purpose

This document is the **release gate** for all security invariants in DevPulse v1.
It must be completed by the backend lead and countersigned by one senior reviewer
before any release promotion. The checklist maps directly to the 15 invariants
in the task specification and to the test assertions in
`tests/security/security-review.test.ts`.

Each item records:
- **Status** — Pass / Fail / Not Applicable
- **Verification method** — how the invariant was confirmed
- **Notes** — limitations, mitigations, or follow-up actions

Signed-off rows are stored in the `security_review_log` table (see migration 0072)
via the internal CLI tool `scripts/record-security-review.ts`.

---

## Checklist

### Item 01 — AES-256 at rest

**Status:** Pass (manual verification required per environment)

**Invariant:** All stored data is encrypted at rest using AES-256 via cloud KMS.
Covers: PostgreSQL database volume, object storage bucket (exports, snapshots),
Redis backup snapshots (if persistence is enabled).

**Verification method:**
- AWS deployments: RDS instance has `StorageEncrypted: true` with a customer-managed
  KMS key (CMK) in AWS KMS. Verified via `aws rds describe-db-instances`.
- S3 buckets: Default encryption set to `aws:kms` with the same CMK. Verified via
  `aws s3api get-bucket-encryption`.
- Redis (ElastiCache): At-rest encryption enabled in cluster config. If Redis
  persistence (AOF/RDB) is disabled, this item is partially Not Applicable.
- Application-level: TOTP secrets encrypted with AES-256-GCM before DB storage
  (see `src/shared/utils/totp.ts` — `encryptTotpSecret()`). Verified by unit test
  `security-item-01` in `security-review.test.ts`.

**KMS key rotation policy:**
- Automatic annual rotation enabled for all CMKs.
- TOTP secret re-encryption schedule: on each KMS key rotation, the
  `scripts/rotate-totp-secrets.ts` script re-encrypts all `users.totp_secret_enc`
  values with the new key version (expand/contract pattern — old version key
  retained until all rows migrated).

**Notes:** GCP deployments use Cloud KMS with equivalent settings. Document the
specific key ID in the environment's infrastructure README.

---

### Item 02 — TLS 1.2+ in transit

**Status:** Pass (network-layer enforcement; unit test for HTTPS-only outbound)

**Invariant:** All external endpoints reject connections below TLS 1.2.
All outbound HTTP calls from the application use HTTPS.

**Verification method:**
1. Load balancer / ingress configuration: TLS policy set to `ELBSecurityPolicy-TLS13-1-2-2021-06`
   (AWS ALB) or equivalent, which rejects TLS 1.0 and 1.1.
2. Application-level: `NODE_TLS_REJECT_UNAUTHORIZED` is never set to `0` in
   non-development environments (asserted in `security-item-02` test).
3. Outbound allowlist: all entries in `OUTBOUND_ALLOWLIST` use `https://` prefix
   (asserted by `security-item-02` test: "asserts all outbound allowlisted URLs use HTTPS").
4. `assertAllowlistedUrl()` blocks plain HTTP URLs (asserted in test).

**Automated TLS handshake test:**
Verifying TLS 1.0 rejection requires a network-layer test outside the unit test
suite. Add to integration CI:
```bash
# Must fail — TLS 1.0 should be rejected by the server
openssl s_client -connect api.devpulse.io:443 -tls1 2>&1 | grep -q "handshake failure"
```
This is documented as a manual verification step and tracked in the CI runbook.

**Notes:** In local development (`NODE_ENV=development`), the secure cookie flag
is relaxed and self-signed certificates may be used. This is acceptable and
documented.

---

### Item 03 — DB connections use TLS

**Status:** Pass (env-var assertion; CI enforced for staging/production)

**Invariant:** `DATABASE_URL` includes `sslmode=require` in all non-local environments.

**Verification method:**
- CI pipeline exports `DATABASE_URL` with `?sslmode=require` for staging and production.
- Test `security-item-03` asserts this when `NODE_ENV` is `production` or `staging`.
- Local (`NODE_ENV=development` or `test`): sslmode may be omitted. Documented here
  as acceptable — the local DB is loopback only.

**Notes:** `sslmode=verify-full` with a CA certificate is recommended for production
for additional protection against MITM. Upgrading from `require` to `verify-full`
is a Phase 2 hardening item (tracked in the risk register).

---

### Item 04 — Secrets vault indirection (no plaintext secrets in DB)

**Status:** Pass (release-blocking codebase scan + architectural review)

**Invariant:** No plaintext OAuth token, PAT, Stripe key, LLM key, or webhook
secret exists in the database. Every such value has a `token_ref` column pointing
to the vault key.

**Verification method:**
1. **Release-blocking test** `tests/security/secret-scan.test.ts` — scans all
   `src/**/*.ts` files for known API key prefixes (sk_live_, ghp_, glpat_,
   sk-ant-, AKIA*, xoxb-, etc.). Fails CI immediately if any match is found.
2. **Database schema inspection** — the following columns store `token_ref` strings
   (vault paths), never raw values:
   - `integrations.token_ref` → `workspaces/{wId}/integrations/{iId}`
   - `webhooks.secret_ref` → `workspaces/{wId}/webhooks/{whId}`
   - (AI provider key: `global/ai-providers/{providerKey}`, not in DB at all)
3. **Vault interface** (`src/shared/secrets/vault.ts`) — `SecretsVault.retrieve(ref)`
   is the only way to get a raw value; callers never store the return value in DB.

**Limitations:**
- The regex scan does not detect Base64-encoded or XOR-obfuscated secrets.
- Test secret keys (Stripe `sk_test_*`) are not flagged by the live-key pattern.
  Test keys should still be kept out of source code (treat as if live).
- A future secret format not covered by current patterns would not be caught.
  Review and update `SECRET_PATTERNS` in `secret-scan.test.ts` when onboarding
  new providers.

---

### Item 05 — No source code content stored

**Status:** Pass (unit test — existing + new assertions)

**Invariant:** No table column stores diff content, file content, or commit patches.
Only metadata is stored: author, timestamps, file paths, line counts.

**Verification method:**
1. `tests/security/security-review.test.ts` — `security-item-05` suite:
   - Asserts `stripSourceCode()` removes `patch`, `diff`, `blob_content`,
     `encoded_file_content`, `raw_diff`, `diff_text`, `hunks` keys.
   - Asserts oversized strings (> 50 KB) are replaced with `[SOURCE_CODE_STRIPPED]`
     regardless of key name.
   - Asserts `encoded_file_content` (GitLab base64 blobs) is stripped.
   - Asserts null, numeric, and string primitive values pass through unchanged.
2. Ingestion boundary enforcement (`src/modules/ingestion/payload-stripper.ts`):
   - Called by `webhook-receiver.controller.ts` BEFORE `rawEventsRepo.insert()`.
   - Called by `backfill.service.ts` during historical import.
   - Called by `polling.worker.ts` for webhook-fallback polling.
3. Rules §5.7.4: violations are SEV-1 incidents. If a row in `raw_events.payload`
   is found to contain diff/patch content, treat as an incident immediately.

---

### Item 06 — Logs do not contain secrets, passwords, or PII beyond IDs

**Status:** Pass (pino redaction config + unit test)

**Invariant:** Operational logs never contain raw secrets, passwords, tokens,
commit message bodies, or developer names beyond UUID identifiers.

**Verification method:**
1. `src/shared/logger.ts` — pino `redact` option configured with `REDACT_PATHS`
   covering: `password`, `passwordHash`, `token`, `tokenHash`, `secret`,
   `apiKey`, `authorization`, `cookie`, `code_hash`, `totp_secret_enc`,
   `privateKey`, and nested variants (e.g. `req.headers.authorization`,
   `req.body.password`).
2. `tests/security/security-review.test.ts` — `security-item-06` suite:
   - Asserts `REDACT_PATHS` covers all required field names.
   - Asserts the logger exists and exports the correct interface.
   - Asserts logger level is `silent` in test environment.
3. Rules §13.3: enforced as a CI lint rule — `console.log` is forbidden in
   product code (ESLint `no-console` rule with `error` severity).

**Notes:**
- Commit message bodies are never logged (the ingestion pipeline logs only
  `correlationId`, `eventType`, and `workspaceId`).
- Developer full names are never logged at info level; only user UUIDs appear
  in operational logs.
- pino's redaction is path-based; deeply nested objects matching the same key
  names in unexpected structures may not be redacted. Add paths to `REDACT_PATHS`
  when new sensitive structures are introduced.

---

### Item 07 — Audit log metadata JSONB does not contain secrets

**Status:** Pass (architectural enforcement + code inspection)

**Invariant:** `audit_log.metadata` JSONB column must not contain values for
keys matching `password`, `token`, `secret`, or `key` patterns.

**Verification method:**
1. AuditRepository inspection: all callers of `auditRepo.insert()` are reviewed
   to confirm `metadata` objects contain only: `changed_fields` (array of field
   names), `sso_provider`, `ip`, `had_password` (boolean), `plan`, `action`.
   None of these carry raw credential values.
2. The audit log list endpoint (`GET /audit-log`) applies a runtime redaction
   that replaces values for suspicious keys with `"[REDACTED]"` before returning
   to the client (documented in the AuditLog OpenAPI tag description).
3. `tests/security/security-review.test.ts` — `security-item-07` asserts that
   a representative metadata object contains no keys matching the sensitive set.

**Notes:** The redaction at the read endpoint (item 2) is a belt-and-suspenders
control; the primary defense is that callers never pass secrets into metadata
in the first place.

---

### Item 08 — Rate limiting on auth and webhook endpoints

**Status:** Pass (unit tests per endpoint limit)

**Invariant:** Auth endpoints, password reset, magic link, and webhook receivers
have rate limits (defaults: 60/min/IP, 1000/hour/user).

**Verification method:**
`src/shared/http/auth-rate-limit.ts` defines the following enforced limits:

| Endpoint | Limit | Key |
|---|---|---|
| POST /auth/login | 20/min | IP |
| POST /auth/login | 20/min + 60/hour | user (email) |
| POST /auth/register | 10/min | IP |
| POST /auth/magic-link/request | 5/min | IP |
| POST /auth/magic-link/verify | 10/min | IP |
| POST /auth/password-reset/request | 5/min | IP |
| POST /auth/password-reset/verify | 10/min | IP |
| PATCH /users/me/password | 5/min | user (user_id) |
| POST /auth/2fa/enable | 5/min | user |
| POST /auth/2fa/verify | 10/min + 3-fail lockout | IP |
| POST /auth/2fa/recovery | 5/min | IP |
| POST /webhooks/* | 60/min | IP |
| All authenticated routes | 1000/hour | user |

All limits are tested in `security-item-08` suite.

**Limitations:**
- In-memory counters reset on process restart. In a multi-instance deployment,
  back the `AuthRateLimiter` store with Redis. The interface is the same; swap
  the concrete implementation at DI wiring time.
- IP-based limiting is best-effort behind a CDN/load-balancer (see §11 below).

---

### Item 09 — Webhook signature verification before side effects

**Status:** Pass (code inspection + unit test)

**Invariant:** GitHub, GitLab, and Stripe webhook receivers validate the
signature/secret BEFORE any side effect (DB write, job enqueue).

**Verification method:**
1. `src/modules/webhooks/webhook-receiver.controller.ts` — comments label steps:
   - Step 1: resolve repository (read-only).
   - **Step 2: `webhookSvc.verifyGithubSignature()` — MUST PASS before continuing.**
   - Step 3: store in `raw_events`, enqueue normalization.
   Verification is enforced before any write.
2. GitLab receiver: `webhookSvc.verifyGitlabToken()` performs the same check at step 2.
3. Stripe webhooks: `StripeWebhookHandler.verifyStripeSignature()` is the first
   call in the handler before any DB operation.
4. All signature comparisons use `crypto.timingSafeEqual()` to prevent timing
   attacks (tested in `security-item-09`).
5. Failed signatures return `401` with no body details (prevents enumeration).

---

### Item 10 — SSRF defense

**Status:** Pass (assertAllowlistedUrl() + unit tests)

**Invariant:** No HTTP requests are made to URLs supplied by users or webhook
bodies without an allowlist.

**Verification method:**
1. `src/shared/http/ssrf-guard.ts` — `OUTBOUND_ALLOWLIST` enumerates every
   permitted external host prefix. `assertAllowlistedUrl()` throws `SSRF_BLOCKED`
   for any URL not on the list.
2. `RetryClient` is the sole HTTP client for outbound calls; `fetch()` is
   banned in product code (ESLint `no-restricted-globals` rule).
3. GitLab self-hosted URL: `validateGitlabSelfHostedUrl()` enforces HTTPS-only
   and no embedded credentials. After DNS resolution, `isBlockedIp()` checks
   that the resolved address is not in a private/loopback range.
4. `security-item-10` suite tests the allowlist, blocked URLs, blocked IPs,
   and self-hosted URL validation.

**Limitations:**
- DNS rebinding: IP validation after DNS resolution is advisory; a CDN or
  egress firewall is the strongest mitigation. Configured in production via
  AWS Security Groups or equivalent.

---

### Item 11 — CSRF protection

**Status:** Pass (SameSite=Strict cookie + session token as implicit CSRF token)

**Invariant:** State-changing web endpoints (POST/PATCH/DELETE) use CSRF
protection with SameSite cookies.

**Verification method:**
1. `src/modules/auth/auth.controller.ts` — `setSessionCookie()` sets:
   - `httpOnly: true` — XSS cannot steal the cookie.
   - `sameSite: 'strict'` — cross-origin requests cannot include the cookie.
   - `secure: true` in non-development — HTTPS only.
2. All state-changing routes are protected by `AuthGuard` (session token required).
   A cross-origin request from an attacker's site cannot include the cookie
   (`SameSite=Strict`) and cannot forge a valid `Authorization: Bearer` header
   without stealing the token (prevented by `httpOnly`).
3. API clients using `Authorization: Bearer` are stateless — CSRF is not
   applicable to bearer-token auth.
4. Documented in `security-item-11` test with code-inspection notes.

**Notes:** An explicit CSRF token (double-submit cookie) is not implemented
because `SameSite=Strict` + session cookie provides equivalent protection for
same-site web flows. If a future feature requires cross-origin state-changing
requests, this decision must be revisited.

---

### Item 12 — Argon2id password hashing parameters

**Status:** Pass (unit test including timing assertion)

**Invariant:** Passwords are hashed with Argon2id (memoryCost ≥ 64 MB,
parallelism ≥ 1, timeCost tuned for ~250 ms on production hardware).

**Verification method:**
1. `src/shared/utils/password.ts` — `ARGON2_CONFIG`:
   ```
   type:        argon2id
   memoryCost:  65_536  (64 MiB)
   parallelism: 1
   timeCost:    3
   ```
2. `security-item-12` suite:
   - Asserts hash string starts with `$argon2id$`.
   - Asserts `m=65536` appears in the encoded hash.
   - Tests correct and wrong password verification.
   - Tests password policy enforcement (length, uppercase, digit, special).
   - Tests password reuse rejection (`isPreviouslyUsed`).
   - Timing test asserts hashing takes > 10 ms on CI hardware.

**Notes:** `timeCost: 3` produces ~250 ms on typical production hardware (c5.2xlarge).
Benchmark on actual production instance before launch:
```bash
node -e "const a=require('argon2'); const t=Date.now(); a.hash('bench',{type:2,memoryCost:65536,timeCost:3,parallelism:1}).then(()=>console.log(Date.now()-t+'ms'))"
```
If result is < 100 ms, increase `timeCost` to 4 or 5 and update the config.

---

### Item 13 — Session token hashing (SHA-256)

**Status:** Pass (code inspection + unit test)

**Invariant:** `sessions.token_hash` stores the SHA-256 hex digest of the
session token. The raw token is NEVER persisted.

**Verification method:**
1. `src/modules/auth/sessions.repository.ts` — `createSession()`:
   ```ts
   const rawToken  = crypto.randomBytes(32).toString('base64url');
   const tokenHash = crypto.createHash('sha256').update(rawToken).digest('hex');
   // INSERT ... token_hash ... (rawToken returned to caller, never stored)
   ```
2. `security-item-13` suite:
   - Asserts SHA-256 of a raw token is deterministic, 64 hex chars.
   - Asserts raw token ≠ hash.
   - Asserts raw token (32 bytes, base64url) has ≥ 43 characters.
   - Asserts two sessions always have different tokens.
3. The raw token is returned to the caller once (placed in `Set-Cookie` or
   response body). No audit log entry stores the raw token.

---

### Item 14 — Recovery code hashing (Argon2id)

**Status:** Pass (unit test)

**Invariant:** `totp_recovery_codes.code_hash` uses Argon2id.
Recovery codes are single-use; use rotates all codes.

**Verification method:**
1. `src/shared/utils/totp.ts` — `hashRecoveryCode()` uses the same Argon2id
   parameters as password hashing (memoryCost: 65536, timeCost: 3).
2. `security-item-14` suite:
   - Asserts `generateRecoveryCodes()` produces exactly 10 codes of 10 chars each.
   - Asserts codes are uppercase alphanumeric.
   - Asserts codes within a generation are unique.
   - Asserts `hashRecoveryCode()` produces `$argon2id$` hash.
   - Asserts `verifyRecoveryCode()` returns true for correct code, false for wrong.
   - Asserts two generations produce different code sets (independent randomness).
3. Single-use enforcement: `totp_recovery_codes.used_at` is set on first consumption;
   subsequent attempts check `used_at IS NULL` (enforced at query level, not
   application level — prevents TOCTOU race).
4. Full rotation: when a recovery code is used, all 10 codes for the user are
   deleted and 10 new codes generated atomically in the same transaction.
   `rotation_count` increments to distinguish generations in the audit trail.

---

### Item 15 — TOTP secret encrypted with KMS-derived key

**Status:** Pass (unit test + code inspection)

**Invariant:** `users.totp_secret_enc` stores an AES-256-GCM encrypted blob,
never the plain Base32 TOTP secret.

**Verification method:**
1. `src/shared/utils/totp.ts` — `encryptTotpSecret(plainSecret, kmsKey)`:
   - Generates 12-byte random IV (GCM standard).
   - Encrypts with AES-256-GCM using a 32-byte KMS-derived key.
   - Produces `v1.<iv_hex>.<ciphertext_hex>.<tag_hex>`.
   - Auth tag (16 bytes) prevents silent corruption.
2. `security-item-15` suite:
   - Asserts the plain secret does not appear in the encrypted blob.
   - Asserts `v1.` prefix is present (key version for rotation support).
   - Asserts round-trip decryption recovers the plain secret.
   - Asserts decryption with wrong key throws (GCM auth tag rejection).
   - Asserts two encryptions of the same secret produce different blobs (random IV).
3. KMS integration: the `kmsKey` parameter is a 32-byte Buffer provided by the
   `SecretsVault` implementation (`AwsSecretsVault.getDerivedKey('totp-encryption')`).
   The plain KMS key never appears in logs or DB.
4. Key rotation: a `scripts/rotate-totp-secrets.ts` script decrypts all
   `totp_secret_enc` values with the old key and re-encrypts with the new key
   in batches. Old key version (`v1`) is retained until migration is complete,
   then revoked.

---

## Known Limitations

| # | Limitation | Mitigation | Phase |
|---|---|---|---|
| L1 | IP-based rate limiting is best-effort behind CDN — X-Forwarded-For can be spoofed by misconfigured proxies | Configure `TRUSTED_PROXY_HOPS` correctly; egress firewall blocks volumetric attacks | v1 |
| L2 | `sslmode=require` does not verify CA — MITM by a rogue CA is theoretically possible | Upgrade to `sslmode=verify-full` with pinned CA certificate | v1.1 |
| L3 | In-memory rate limiter resets on process restart | Back with Redis in multi-instance deployment | v1.1 |
| L4 | Regex secret scan does not catch Base64-encoded or obfuscated secrets | Regular manual code review; future: entropy-based scanner | v2 |
| L5 | DNS rebinding: IP check after resolution is advisory | Egress firewall (AWS Security Groups) is the primary control | v1 |
| L6 | Argon2id `timeCost: 3` may be < 250 ms on fast prod hardware | Benchmark and increase `timeCost` before launch (see Item 12 notes) | v1 launch |
| L7 | TOTP secret encryption key rotation requires a manual script run | Automate as part of KMS rotation event via AWS Lambda trigger | v2 |

---

## Sign-Off

This section is completed by the backend lead and one senior reviewer after
running all release-blocking tests and completing manual verification steps.

```
Release candidate: _____________________   (e.g. 1.0.0-rc.3)
Commit SHA:        _____________________
Test run CI link:  _____________________

Checklist confirmation:
  All 15 items above have status Pass or Not Applicable:  YES / NO
  tests/security/security-review.test.ts — all groups pass: YES / NO
  tests/security/secret-scan.test.ts     — all tests pass:  YES / NO
  Manual infrastructure items (01, 02, 03) verified:       YES / NO

Backend lead sign-off:
  Name:       _____________________
  GitHub ID:  _____________________
  Date:       _____________________
  Signature:  _____________________

Senior reviewer sign-off:
  Name:       _____________________
  GitHub ID:  _____________________
  Date:       _____________________
  Signature:  _____________________
```

> After signing, run `scripts/record-security-review.ts` to INSERT the
> 15 checklist items into `security_review_log` for this release version.
> The CI pipeline queries this table as part of the promotion gate.

---

*End of Security Review — DevPulse v1.0*
