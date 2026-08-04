# DevPulse — Backend Rules & Guidelines

| Field | Value |
|---|---|
| **Document** | Backend Engineering Rules & Guidelines |
| **Version** | 1.0 |
| **Applies to** | Node.js API + workers, PostgreSQL, Redis/BullMQ |
| **Status** | Authoritative for backend contributors |
| **Companions** | PRD v1.0 · TRD v1.0 · Backend Implementation Plan v1.0 |

Rules use **MUST / MUST NOT** (non-negotiable, blocks the PR), **SHOULD / SHOULD NOT** (strong default, deviation needs a written reason), and **MAY** (explicit permission). Cite rules by their section number in PR reviews — e.g. "Violates §3.2 — raw SQL only."

---

## 1. Core Tenets

These decide every close call:

1. **Privacy is the product.** When privacy and convenience conflict, privacy wins. Every individual-data path goes through the Consent Guard (§4) — no exceptions, no shortcuts.
2. **Consent is enforced by the system, not requested of reviewers.** Repositories returning individual data require a `ConsentDecision` parameter at the type level; the compiler refuses calls that skip the guard.
3. **Raw SQL, no ORM.** Discipline replaces magic. Every query lives in a `.sql` file with generated types.
4. **Modular monolith, strict boundaries.** Modules talk through services and events, never through each other's tables.
5. **Reversible by design.** Migrations are expand/contract. Features ship behind flags. Prompts are versioned. The path back from a bad deploy is short and rehearsed.
6. **Audit and observability are not retrofits.** Audit writes happen in the same transaction as the action; correlation IDs propagate from request through every queue job.

---

## 2. Workflow

### 2.1 Branching and commits

- **2.1.1 — MUST** Trunk-based on `main`. No direct pushes — ever, even typos. Feature branches are short-lived (target under 5 days).
- **2.1.2 — MUST** Branch names: `<type>/<scope>-<short-description>` where type ∈ `{feat, fix, chore, refactor, perf, test, ops, docs}`. Example: `feat/consent-guard-cache`.
- **2.1.3 — MUST** Commits follow **Conventional Commits**: `<type>(<scope>): <subject>` — imperative, lowercase, no trailing period. Body explains **why**, not what.
- **2.1.4 — MUST** Squash on merge by default.

### 2.2 Pull requests

- **2.2.1 — MUST** PR includes intent, a curl example for user-facing changes, and the DoD checklist for the area touched.
- **2.2.2 — SHOULD** PRs stay under 400 lines of meaningful change. Larger PRs need justification.
- **2.2.3 — MUST NOT** Approve your own PR or merge on red CI.
- **2.2.4 — MUST NOT** Force-push during active review. Push fixes as new commits so reviewers can see what changed.

### 2.3 Required reviewers

| Change touches | Approvals |
|---|---|
| Application code (default) | 1 reviewer |
| Database migration | 2 reviewers, one senior |
| Consent guard, RBAC, auth | 2 reviewers including backend lead |
| Billing / Stripe | 2 reviewers including backend lead |
| AI prompts (production-active) | 2 reviewers including AI owner |
| Public API contract | 2 reviewers, one senior |

A reviewer **MUST** verify the rule checklist for the area, run one non-happy-path scenario mentally, and block on any MUST violation. "LGTM" without engagement is not a review.

### 2.4 CI gates

A PR MUST NOT merge unless **all** pass: typecheck (`tsc --noEmit`), lint, unit tests, integration tests against real Postgres + Redis, `pgtyped` regeneration clean, OpenAPI diff committed, secret scanner clean, build green for api and worker.

---

## 3. TypeScript and Code

- **3.1 — MUST** `strict: true` and `noUncheckedIndexedAccess: true`. Disabling strict checks per-file is forbidden.
- **3.2 — MUST NOT** Use `any` in product code. Use `unknown` and narrow with a guard. Exception: untyped third-party libraries, isolated to one declaration file.
- **3.3 — MUST NOT** Use non-null assertions (`x!`) in product code. Use a guard.
- **3.4 — MUST** Closed sets are typed as string literal unions, not `string`. Use branded types for IDs (`WorkspaceId`, `MembershipId`) to prevent mixing.
- **3.5 — SHOULD** Functions return a `Result` type or throw a typed `AppError` — never return `null` to mean "error."
- **3.6 — MUST NOT** Use boolean parameters in public APIs of a module. Use an options object so the call site reads clearly.
- **3.7 — SHOULD** Functions do one thing (if you describe it with "and," split it), take ≤4 parameters, and stay under cyclomatic complexity 10.
- **3.8 — SHOULD NOT** Use default exports. Named exports are greppable.
- **3.9 — SHOULD** Files stay under 400 lines.
- **3.10 — MUST** Comments explain **why**, not what. `TODO` comments include an owner and ticket: `// TODO(alice, DEV-123): switch to streaming once...`.
- **3.11 — MUST NOT** Use `console.log` in product code. Use the structured logger (§9).
- **3.12 — MUST** ESLint warnings are treated as errors in CI. Prettier is the only formatter — don't hand-format.

---

## 4. Consent & Privacy (the cornerstone)

DevPulse is not a surveillance tool. Managers see team aggregates by default. Individual developer data — names, sub-score breakdowns, drilldowns, narratives — is visible to others only when the developer has granted explicit, scoped consent.

### 4.1 Consent states (closed set)

```
not_invited ─▶ pending ─▶ accepted_no_consent ◀──────▶ individual_consent
                              │                                 │
                              └────────────▶ paused ◀───────────┘
```

Consent is **scoped**: `metrics_consent` and `ai_narrative_consent` are independent flags. A developer may opt into metric drilldowns without opting into AI narrative sharing.

### 4.2 The Consent Guard

- **4.2.1 — MUST** Every code path that reads or returns individual developer data passes through `ConsentGuard.assertCanView(viewer, subject, scope)` before the data is returned.
- **4.2.2 — MUST** The guard returns `'full'` (proceed with named data) or `'aggregate_only'` (caller projects to anonymous form). On `paused` or locked states, it throws `CONSENT_NOT_GRANTED` or `TRACKING_PAUSED`.
- **4.2.3 — MUST** Repositories that return individual data accept a `ConsentDecision` parameter at the type level. The compiler refuses calls that skip the guard.
- **4.2.4 — MUST NOT** Re-implement consent checking inline. There is one guard.
- **4.2.5 — MUST NOT** Bypass the guard for logging, debugging, test endpoints, admin override, or any rationale.

### 4.3 What aggregate-only means

When the guard returns `aggregate_only`, the response **MUST**:

- Omit the developer's name and platform handles.
- Contribute their metrics to an aggregate row labeled neutrally ("3 non-consented developers").
- Not expose Commit Context Score sub-score breakdowns.
- Not leak the name through error messages, audit entries surfaced to non-admins, or `source_data_ref` fields.

### 4.4 Who decides

- **4.4.1 — MUST** Only the developer themselves changes their own consent. The API rejects admin/manager overrides with `403`.
- **4.4.2** Admins MAY resend a consent invitation; they MAY NOT pre-accept it.

### 4.5 Tracking paused

- **4.5.1 — MUST** When consent is `paused`, the normalization worker drops events attributed to that developer before insertion into `normalized_events`. Webhooks are accepted at the edge but not persisted as individual data.
- **4.5.2** Historical data is frozen — neither deleted nor served as individual data while paused.

### 4.6 Caches and consent

- **4.6.1 — MUST** Cache keys for individual data include a **consent fingerprint** — a hash of `(membership_id, consent_state)` pairs in the workspace.
- **4.6.2 — MUST** A consent change rotates the fingerprint, invalidating individual-data caches automatically. The invalidation has at least one test.

### 4.7 Audit

- **4.7.1 — MUST** Every consent state change is written to `audit_log` in the **same transaction** as the change. A failed audit write rolls back the action.
- **4.7.2 — MUST** Audit entries record actor user ID, target membership ID, prior state, new state, timestamp. Retention is 12 months minimum.

### 4.8 NL Query consent (the riskiest surface)

- **4.8.1 — MUST** Data fetched for an NL query passes through the consent guard **before** being included in the LLM prompt.
- **4.8.2 — MUST** Non-consented developers are replaced with anonymous handles (`developer_a`, `developer_b`) in the data passed to the LLM and in the final response.
- **4.8.3 — MUST** The response stores `consent_decisions` so the audit trail shows who was redacted.
- **4.8.4 — MUST NOT** Name a non-consented developer in the answer, even if the manager phrases the question naming them.

### 4.9 The release-blocking consent test matrix

- **4.9.1 — MUST** Every new endpoint or worker touching individual developer data adds rows to `tests/consent/` covering all **5 consent states × 3 roles × applicable scopes**.
- **4.9.2 — MUST** The matrix passes 100% before any release. A failure blocks deploy to staging or production.

### 4.10 Privacy by default

- **4.10.1 — MUST** New data surfaces default to the most restrictive visibility. Opening up later is a deliberate change; restricting later is hard.
- **4.10.2 — MUST** The leaderboard only shows developers with `individual_consent`, and is **card view with badges only** — never a ranked list (PRD design choice).
- **4.10.3 — MUST** Pseudonymisation mode (workspace flag) is honoured by every output surface: dashboards, reports, notifications, exports, snapshots.

---

## 5. SQL & Database (No ORM)

### 5.1 Where SQL lives

- **5.1.1 — MUST** All SQL lives in `.sql` files under `sql/<module>/<query_name>.sql`. **No SQL strings in TypeScript files.**
- **5.1.2 — MUST** One query per file. Multi-statement files are forbidden except for migrations.
- **5.1.3 — MUST** File names are `snake_case` and verb-first: `insert_audit_event.sql`, `select_dev_daily_range.sql`, `upsert_commit_context_score.sql`.
- **5.1.4 — MUST** Each `.sql` is paired with a `pgtyped`-generated `.types.ts` (committed). Drift fails CI.

### 5.2 Query authoring

- **5.2.1 — MUST** All parameters are positional bindings (`$1`, `$2`). Never interpolate values into SQL.
- **5.2.2 — MUST NOT** Use template literals to build SQL that includes `SELECT|INSERT|UPDATE|DELETE|MERGE`. ESLint enforces this.
- **5.2.3 — MUST** Use `= ANY($1::uuid[])` for lists. Never build `IN (...)` from string concatenation.
- **5.2.4 — MUST** Use parameterized casts (`$1::uuid`, `$1::date`) where Postgres needs the help.
- **5.2.5 — SHOULD** Prefer `INSERT ... ON CONFLICT` over `SELECT-then-INSERT` patterns that race.
- **5.2.6 — SHOULD NOT** Use `SELECT *`. List columns explicitly so adding a column doesn't silently change row shape.
- **5.2.7 — MUST** Use CTEs/subqueries to combine N reads into one. The N+1 problem exists without an ORM — it's just easier to spot.

### 5.3 Dynamic shape

- **5.3.1 — MUST** Where filter shape is genuinely dynamic (saved layouts, optional filters), use a **closed whitelist** of allowed columns and operators in code. User input chooses keys, never raw SQL.
- **5.3.2 — MUST** `ORDER BY` columns come from a whitelisted set; never from user-supplied strings.
- **5.3.3 — MUST** `LIMIT` is capped server-side (default 100 for list endpoints).

### 5.4 Transactions

- **5.4.1 — MUST** Atomic write sequences use `withTransaction(fn)`.
- **5.4.2 — MUST** Consent-state changes and billing state transitions use isolation `SERIALIZABLE`. Other writes default to `READ COMMITTED`.
- **5.4.3 — MUST NOT** Perform external I/O (HTTP, LLM calls) inside a database transaction. Commit, then call.
- **5.4.4 — SHOULD** Transactions stay under 1 second on the hot path. Bulk operations split into chunks.

### 5.5 Indexes

- **5.5.1 — MUST** Every new query pattern adds the index it needs in the same migration as the query. "We'll add the index later" is forbidden.
- **5.5.2 — MUST** New indexes on large tables use `CREATE INDEX CONCURRENTLY` in production.
- **5.5.3 — MUST** Composite indexes follow leftmost-prefix. Document supported query patterns in a migration comment.

### 5.6 Schema design

- **5.6.1 — MUST** Primary keys are `UUID` via `gen_random_uuid()` unless measured reason for `BIGSERIAL` (high-volume append-only logs).
- **5.6.2 — MUST** All tables include `created_at TIMESTAMPTZ NOT NULL DEFAULT now()`. Mutable tables also `updated_at`.
- **5.6.3 — MUST** Timestamps are `TIMESTAMPTZ`, never `TIMESTAMP`.
- **5.6.4 — MUST** Money is `BIGINT` cents, never `FLOAT` or `NUMERIC` for runtime arithmetic.
- **5.6.5 — MUST** Enumerated string values are `TEXT NOT NULL` with `CHECK` constraints. Do not use Postgres `ENUM` types (painful to alter).
- **5.6.6 — MUST** Foreign keys are declared explicitly with deliberate `ON DELETE` behaviour (`CASCADE`, `SET NULL`, or `RESTRICT`) — never left default.
- **5.6.7 — SHOULD** `JSONB` is for genuinely schemaless data (raw webhook payloads, prompt metadata). Fields queried by filters or joins MUST be columns.

### 5.7 The "no source code stored" rule

- **5.7.1 — MUST** No table column stores diff content, file content, or commit patches. Only metadata: author, timestamps, file paths, line counts.
- **5.7.2 — MUST** Ingestion strips code/diff fields from webhook payloads **before** persisting `raw_events`.
- **5.7.3 — MUST** A test asserts that after replaying a payload containing source-code-like fields, the persisted `raw_events.payload` does not contain them.
- **5.7.4** Violations are **incidents (SEV-1)**, not bugs.

### 5.8 Performance review

- **5.8.1 — MUST** Every new aggregate or dashboard query is reviewed with `EXPLAIN (ANALYZE, BUFFERS)` against representative data. Output is pasted in the PR description.
- **5.8.2 — MUST** Queries exceeding the §10 latency budget are optimized or pre-computed before merge.
- **5.8.3** `pg_stat_statements` is enabled in all environments. Slowest queries are reviewed weekly.

### 5.9 Database roles

- **5.9.1 — MUST** Migrations run as a privileged role. The API role has narrower grants. Worker pools run as their own role.
- **5.9.2 — MUST NOT** Any role has `SUPERUSER` in a non-local environment.

---

## 6. Migrations

- **6.1 — MUST** Pure `.sql` files in `db/migrations/`. Tool: `node-pg-migrate` or `dbmate`.
- **6.2 — MUST** Every migration has matching `*.up.sql` and `*.down.sql`. A migration without a working `down` is unacceptable.
- **6.3 — MUST** Files are numbered monotonically (`0001_*`, `0002_*`). **Never** renumber. **Never** edit a merged migration — write a new one.
- **6.4 — MUST** Follow **expand/contract** for zero-downtime deploys:
  - **Expand**: add new shape (column, table) in a release.
  - **Backfill**: idempotent, resumable, in batches.
  - **Cut over**: application reads the new shape.
  - **Contract**: drop the old shape in a **later** release.
  
  Combining a destructive schema change with code that requires it in one PR is **forbidden**.
- **6.5 — MUST NOT** Rename columns in a single migration. Add new, copy, remove old (expand/contract).
- **6.6 — MUST NOT** Drop columns or tables in the same release as removing their code references. The contract phase is its own release.
- **6.7 — MUST** Adding `NOT NULL` columns to non-empty tables includes a backfill in the same migration (DEFAULT or batched UPDATE).
- **6.8 — MUST** Two reviewers on every migration PR. Reviewers verify forward correctness, reverse correctness, indexes match query patterns, and no destructive change without a contract phase.
- **6.9 — MUST** Migration up + down round-trip passes in CI against a production-shaped fixture.

---

## 7. Module Boundaries & Architecture

The backend is a modular monolith. Modules mirror the PRD: `workspace`, `consent`, `integrations`, `ingestion`, `metrics`, `ai`, `reports`, `dashboard`, `anomaly`, `developer`, `notifications`, `admin`, `billing`, `auth`, `teamhealth`, plus `shared/`.

- **7.1 — MUST NOT** A module reads or writes another module's tables directly. Cross-module data access goes through that module's service.
- **7.2 — MUST NOT** A module imports another module's repositories or SQL files.
- **7.3 — MAY** Modules publish events on the internal event bus (`shared/events`) that other modules consume. This is the preferred decoupling pattern.
- **7.4 — MUST** Each module has an `index.ts` listing public symbols. Imports from outside the module go through `index.ts`. Anything not exported is private.
- **7.5 — MUST** Layering inside a module is top-down:

```
Controller  →  Service  →  Repository  →  SQL (.sql files)
              │
              └──▶ Other module's Service (via interface)
```

- **7.6 — MUST** Controllers validate input, invoke a service, and format output. **No business logic.**
- **7.7 — MUST** Services orchestrate repositories. **No SQL.**
- **7.8 — MUST** Repositories map between SQL rows and domain types. **No business logic.**
- **7.9 — MUST** Adding to `shared/` requires the backend lead's approval. The bar is high.

---

## 8. API, Validation, Errors

### 8.1 API design

- **8.1.1 — MUST** All endpoints under `/api/v1`. No breaking changes to v1 — additive only.
- **8.1.2 — MUST** Standard REST verbs. Resource collections are plural. Nested resources reflect ownership; avoid more than 2 nesting levels.
- **8.1.3 — MUST** Request and response bodies are JSON. Response shapes are documented in OpenAPI — the spec is the contract.
- **8.1.4 — MUST** List endpoints return `{ items: [...], nextCursor: "..." }` with cursor-based pagination for any unbounded list. Max page size 100.
- **8.1.5 — MUST NOT** Return data not declared in the OpenAPI response schema. Accidental over-sharing is a security defect; project through a serializer.
- **8.1.6 — MUST NOT** Use `200` with `{ ok: false }`. Use a non-2xx status code.
- **8.1.7 — MUST** Endpoints that create externally-visible side effects (email send, payment, third-party API post) accept an `Idempotency-Key` header.

### 8.2 Status codes

| Code | Use |
|---|---|
| `200` / `201` / `204` | Success / created / no content |
| `400` | Validation error |
| `401` | Not authenticated |
| `403` | Authenticated but not authorized — RBAC or consent |
| `404` | Resource does not exist *or* exists but caller is not allowed to know (prevents enumeration) |
| `409` | Conflict / idempotent replay with different body |
| `410` | Permanently gone (expired snapshot) |
| `429` | Rate limited |

### 8.3 Validation

- **8.3.1 — MUST** Every API request is validated at the controller boundary with a **Zod** schema (shared with the web client via the monorepo).
- **8.3.2 — MUST** Validate query string, path params, and request body separately and explicitly.
- **8.3.3 — MUST** Bound every string length, every numeric range, every enum, and every format (UUID, email, ISO date).
- **8.3.4 — MUST** Cross-field constraints (e.g. `from < to`) live in the schema, not the service.

### 8.4 Error handling

- **8.4.1 — MUST** Every thrown error in product code is an `AppError` subclass with a stable `code`, HTTP status, user-safe message, and optional `details`.
- **8.4.2 — MUST NOT** Throw raw `Error`, strings, or unstructured objects.
- **8.4.3 — MUST** New error codes are added to the shared catalogue in `shared/errors/codes.ts` with a comment on when they're thrown.
- **8.4.4 — MUST** Errors return the uniform envelope:

```json
{ "error": { "code": "CONSENT_NOT_GRANTED", "message": "...", "details": {}, "correlationId": "..." } }
```

- **8.4.5 — MUST NOT** Include stack traces, DB errors, secrets, or PII (beyond what was in the request) in `details`. Operational errors map to user-facing responses; programmer errors become `INTERNAL_ERROR`.
- **8.4.6 — MUST NOT** Swallow errors. `catch (e) {}` is forbidden. If a failure is truly safe to ignore, log at `warn` and explain in a comment.
- **8.4.7 — MUST NOT** Errors in consent or billing paths are silent. Both are audited and surfaced.
- **8.4.8 — MUST** Plan-limit errors return structured codes (`PLAN_LIMIT_DEVELOPERS`, `FEATURE_NOT_IN_PLAN`) with an `upgrade_to` field. AI provider outages do not block reports — degrade by omitting AI sections.

### 8.5 External call resilience

- **8.5.1 — MUST** GitHub, GitLab, Stripe, LLM provider, and email calls go through the shared retry/backoff wrapper. Default: 3 retries with exponential backoff and jitter; circuit breaker opens after sustained failure.
- **8.5.2 — MUST** Webhook receivers and billing webhooks are idempotent on the platform's event ID. Replays produce no duplicate side effects.
- **8.5.3 — MUST** Queue handlers tolerate at-least-once delivery.

---

## 9. AI / LLM Rules

- **9.1 — MUST** All LLM calls go through the `LLMProvider` interface defined in `modules/ai/providers/`. **Do not inline an LLM SDK in feature code.**
- **9.2 — MUST NOT** Reference a specific provider's brand, model name, or hardcoded vendor in feature code outside the adapter folder. The interface is provider-agnostic by design.
- **9.3 — MUST** All LLM calls happen server-side from worker processes. **No client ever sees a provider API key.** Keys live in the secrets vault.
- **9.4 — MUST** Switching providers is a config change with no code change. CI smoke-tests this with a mock second adapter.
- **9.5 — MUST** Prompts are versioned in `prompt_templates`, loaded by `(key, version)`. **Do not inline prompts as string literals.** Activating a new prompt version requires two reviewers.
- **9.6 — MUST** Generated narratives and insights pass a tone check (regex + lightweight classifier) before returning. Failures regenerate with a stricter prompt; persistent failures are dropped.
- **9.7 — MUST NOT** Generate content that is punitive, ranks individuals by perceived worth, or makes personality judgments.
- **9.8 — MUST** Data passed to any LLM call has had the consent guard applied. Non-consented developer names never appear in prompts (cross-reference §4.8).
- **9.9 — MUST** Every classification and forecast stores a confidence value. Low-confidence outputs are flagged and displayed with a qualifier.
- **9.10 — MUST** Message-quality assessments and commit classifications are cached by message hash. Per-workspace and global cost caps are configured with alerts at 80%.
- **9.11 — MUST** AI outages do not block reports, ingestion, or dashboards. Commit classification falls back to "unclassified" with retry; insights skip rather than block.

---

## 10. Performance Budgets

| Surface | p95 budget | p99 budget |
|---|---|---|
| Webhook receiver | 200 ms | 500 ms |
| `/api/v1/dashboard/*` (warm cache) | 100 ms | 250 ms |
| `/api/v1/dashboard/*` (cold) | 500 ms | 1000 ms |
| Auth endpoints | 250 ms | 500 ms |
| Report generation (per workspace) | 2 minutes | 5 minutes |

- **10.1 — MUST** Endpoints exceeding budget on representative data are optimized or pre-computed before merge.
- **10.2 — MUST NOT** Loop calls the DB once per item (N+1). Batch with `WHERE id = ANY($1::uuid[])` or rewrite as a join. Reviewers flag N+1 patterns immediately.
- **10.3 — MUST** Heavy aggregates (Commit Context Score, bus factor, collaboration density) are pre-computed by workers and stored. **Do not recompute from `raw_events` at request time.**
- **10.4 — MUST** Hot dashboard payloads cached in Redis with documented TTLs per namespace. Individual-data cache keys include the consent fingerprint (§4.6).
- **10.5 — SHOULD** Use cache stampede protection (single-flight or jittered TTLs) where applicable.
- **10.6 — MUST NOT** Read full event tables into memory. Stream, paginate, or pre-aggregate. Heavy workers (PDF rendering, CSV export) run in a dedicated pool with strict memory limits.

---

## 11. Security & Auth

### 11.1 Secrets and tokens

- **11.1.1 — MUST NOT** Commit secrets. Pre-commit hook + CI secret scanner are safety nets, not primary defense.
- **11.1.2 — MUST** Secrets live in the vault (AWS Secrets Manager / GCP Secret Manager / Vault). Code references by key, never by value.
- **11.1.3 — MUST NOT** Log secret values, even at debug level. Wrappers redact known sensitive fields.
- **11.1.4 — MUST** Rotate any secret that was logged, committed, or shared in chat.
- **11.1.5 — MUST** OAuth tokens, PATs, Stripe keys, LLM keys are stored only in the vault. The database holds references (`token_ref`), never values.

### 11.2 Transport and storage

- **11.2.1 — MUST** All external traffic uses TLS 1.2+. All data at rest is encrypted (AES-256 via cloud KMS). DB connections use TLS in non-local environments.

### 11.3 Passwords and sessions

- **11.3.1 — MUST** Hash passwords with **Argon2id** (memory ≥ 64 MB, parallelism ≥ 1, iterations tuned ~250 ms on production hardware).
- **11.3.2 — MUST** Enforce password policy (min 8 chars, 1 uppercase, 1 digit, 1 special; reject last 5 hashes).
- **11.3.3 — MUST NOT** Reveal whether an email exists on wrong password. Use generic "Invalid credentials."
- **11.3.4 — MUST** Session tokens stored hashed in `sessions`; raw token never appears in logs. Reset links: 60 min. Magic links: 15 min. Default session: 7 days; remember-me: 30 days.

### 11.4 2FA

- **11.4.1 — MUST** TOTP secrets encrypted with a KMS-derived key before storage.
- **11.4.2 — MUST** Recovery codes (10) generated at setup, hashed, shown once, single-use. Use rotates all codes and emails the user.
- **11.4.3 — MUST NOT** Disable 2FA in non-local environments.

### 11.5 Defensive controls

- **11.5.1 — MUST** Every incoming webhook (GitHub, GitLab, Stripe) verifies the signature/secret before any side effect. Failures → `401`, no body details.
- **11.5.2 — MUST NOT** Make HTTP requests to URLs supplied by users or webhook bodies without an allowlist (SSRF defense).
- **11.5.3 — MUST** Web endpoints use SameSite cookies + CSRF tokens for state-changing requests.
- **11.5.4 — MUST** Auth endpoints, password reset, magic link, and webhook receivers are rate-limited. Defaults: 60/min/IP, 1000/hour/user.

### 11.6 PII

- **11.6.1 — MUST NOT** Log PII in operational logs except IDs (UUIDs). Names and emails appear only in audit trail or user-facing communication.
- **11.6.2 — MUST** GDPR deletion anonymizes attributable rows within 30 days. Aggregates are retained without attribution.

---

## 12. Background Jobs (BullMQ on Redis)

- **12.1 — MUST** BullMQ is the only queue backend. Custom in-memory queues are forbidden.
- **12.2 — MUST** Job names follow `<module>.<action>`: `ingestion.normalize`, `reports.daily.generate`.
- **12.3 — MUST** Job handlers are idempotent. The same job replayed produces the same outcome and no duplicate side effects.
- **12.4 — MUST** Handlers complete within configured timeouts (default 30 s short / up to 10 min for backfill chunks). Long jobs are chunked.
- **12.5 — MUST** Handlers propagate correlation IDs from the trigger and log start/end/outcome.
- **12.6 — MUST NOT** Handlers read or write across module boundaries directly — invoke services.
- **12.7 — MUST** Default retry is 3 attempts with exponential backoff. Exhausted jobs land in DLQ; DLQ growth triggers alerts. DLQ replay is a documented runbook, not automatic.
- **12.8 — MUST** Repeatable jobs are deduplicated. Replay protection prevents double-firing on deploy.
- **12.9 — MUST NOT** Hardcode UTC offsets in scheduling. Use `luxon` or `date-fns-tz` against workspace timezone.
- **12.10 — MUST NOT** Use system cron — it doesn't survive container rescheduling cleanly.

---

## 13. Logging & Observability

- **13.1 — MUST** Use `pino` JSON logging. **No `console.log`** in product code.
- **13.2 — MUST** Every log line includes `correlationId`, `workspaceId` (when known), `userId` (when known), and a `message` field.
- **13.3 — MUST NOT** Log secrets, raw tokens, passwords, PII beyond IDs, or commit message bodies. Sensitive fields are redacted by a logger serializer.
- **13.4 — MUST** Every incoming HTTP request has an `x-correlation-id` (generated if missing) propagating to queue jobs and outbound HTTP calls. Error responses include it.
- **13.5 — MUST** Every new repository, service, and worker emits invocation count, latency histogram, and error rate via `prom-client`. Business metrics (reports generated, AI cost, anomalies detected) are tracked alongside system metrics.
- **13.6 — MUST** OpenTelemetry spans cover HTTP requests, queue handlers, sampled DB queries, and outbound API calls.
- **13.7 — MUST** Every alert has a runbook link. Alerts without runbooks are not allowed in production. Alerts fire on DLQ growth, sync `failed`, AI provider outage, payment failures, sustained latency budget breaches, and elevated error rates.
- **13.8** The **audit log** (PRD product feature) is distinct from operational logs — different table, 12-month retention minimum, **written in the same transaction as the action**. Audit entries are immutable.

---

## 14. Testing

- **14.1** Unit tests are most numerous (cover service logic and pure functions). Integration tests use a real Postgres (testcontainers). E2E tests cover critical flows — few, high value.
- **14.2 — MUST** The consent enforcement matrix (5 states × 3 roles × scopes) passes 100% before any release.
- **14.3 — MUST** Auth/2FA flows, billing webhook idempotency, and migration up/down round-trips pass before release.
- **14.4 — SHOULD** Prefer **fakes** (lightweight in-memory implementations) over mocks. External services (LLM provider, Stripe, GitHub API) have fakes for tests.
- **14.5 — MUST NOT** Mock the database. Integration tests use a real Postgres.
- **14.6 — MUST** Tests are deterministic. Flaky tests are bugs — quarantine and fix, don't ignore. Inject a clock; never use `new Date()` directly in a test. Random data uses a seeded generator.
- **14.7 — SHOULD NOT** Use snapshot tests for API responses or HTML. They rot and get blindly updated.
- **14.8 — MUST** Each new aggregate query has a basic performance assertion under a budget against representative data.

---

## 15. Anti-Patterns (Forbidden by Default)

Each is forbidden unless an ADR justifies the exception.

**Architecture & code**

- Adopting an ORM "for ergonomics."
- Sharing tables between modules instead of going through services.
- Microservices without a measured need (v1 is a modular monolith).
- Custom queue, scheduler, or caching layer instead of BullMQ + Redis.
- `any` in product code; template-string SQL; `console.log`; `eval`; silent `try/catch (e) {}`; positional booleans in public APIs; default exports; magic numbers without a named constant.

**Data & consent**

- Bypassing the consent guard "just for an internal tool."
- Logging developer names or commit message bodies at info level.
- Storing source code content in any form.
- Caching individual data without a consent fingerprint.
- Building a leaderboard as a ranked list (it's a card view with badges).
- Adding individual-data surfaces without extending the consent test matrix.

**Security**

- Storing tokens or secrets in the database in plaintext.
- Disabling 2FA in non-local environments.
- Bypassing webhook signature verification.
- Fetching user-supplied URLs without an allowlist.
- Including stack traces or DB errors in user-visible responses.

**Workflow & data**

- Pushing directly to `main`; approving your own PR; force-pushing during review; merging on red CI.
- Renaming or editing a merged migration.
- Combining a destructive schema change with code in one deploy.

**AI**

- Inlining an LLM SDK call in feature code.
- Embedding prompts as string literals.
- Exposing a provider API key to the client.
- Sending non-consented developer names into LLM prompts.
- Hardcoding a model name or vendor.

---

## Appendix — PR Reviewer Quick Checklist

**Every PR**
- [ ] CI green; tests added or updated
- [ ] No `any`, no template-string SQL, no `console.log`, no secrets
- [ ] Audit log written if action is auditable
- [ ] Error codes added to catalogue if new
- [ ] OpenAPI updated if API shape changed
- [ ] No cross-module DB access

**Individual-data PR**
- [ ] `ConsentGuard.assertCanView()` invoked
- [ ] Aggregate-only projection correct
- [ ] Consent matrix tests added (5 states × 3 roles × scopes)
- [ ] Cache keys include consent fingerprint
- [ ] No leak via error messages, audit, or `source_data_ref`

**Migration PR**
- [ ] `up.sql` and `down.sql` both present; round-trip tested
- [ ] Expand/contract for any breaking change
- [ ] Indexes match new query patterns
- [ ] `CREATE INDEX CONCURRENTLY` for large tables in production
- [ ] Two reviewers; description explains the data shape change

**AI PR**
- [ ] All calls through `LLMProvider` interface; no vendor name in feature code
- [ ] Prompts in `prompt_templates`, not literals
- [ ] Consent scrubbing applied before any LLM call
- [ ] Tone guardrail in place; confidence and `source_data_ref` populated
- [ ] Cost cap and degradation tested

**Billing PR**
- [ ] Two reviewers including backend lead
- [ ] Stripe webhook idempotent on event ID
- [ ] Plan gating tested per plan
- [ ] Graceful degradation, not crash, on payment failure
- [ ] Audit log written for plan changes

---

*End of Backend Rules & Guidelines — DevPulse v1.0*
