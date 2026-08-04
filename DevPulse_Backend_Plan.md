# DevPulse — Backend Implementation Plan

| Field | Value |
|---|---|
| **Document** | DevPulse Backend Implementation Plan |
| **Version** | 1.0 |
| **Classification** | Confidential |
| **Source Specs** | DevPulse PRD v1.0 · DevPulse TRD v1.0 |
| **Stack** | Node.js + TypeScript · PostgreSQL (raw SQL, no ORM) · Redis · BullMQ |
| **Scope** | Backend (API + workers) for v1 — 15 PRD modules, three clients |

---

## Table of Contents

1. How to Read This Plan
2. Guiding Principles
3. Team, Roles and Conventions
4. Critical Path and Sequencing
5. Cross-Cutting Workstreams (run throughout)
6. **Phase 0** — Foundation & Tooling
7. **Phase 1** — Core Platform (Auth, RBAC, Consent Guard, Audit)
8. **Phase 2** — Workspace, Members, Onboarding
9. **Phase 3** — Git Integration & Webhook Receiver
10. **Phase 4** — Ingestion & Normalization Pipeline
11. **Phase 5** — Metrics Engine + Commit Context Score
12. **Phase 6** — AI Layer (Provider-Agnostic)
13. **Phase 7** — Daily & Weekly Reports
14. **Phase 8** — KPI Dashboard APIs
15. **Phase 9** — Anomaly Detection
16. **Phase 10** — Developer Personal Features
17. **Phase 11** — Notifications System
18. **Phase 12** — Settings & Admin APIs
19. **Phase 13** — Billing & Subscription
20. **Phase 14** — Reporting & Export
21. **Phase 15** — Security Hardening & GDPR
22. **Phase 16** — Team Health & Collaboration
23. **Phase 17** — Performance, Load Test, Launch Prep
24. Risk Register
25. Definition of Done (per feature)
26. Release Criteria

---

## 1. How to Read This Plan

Each phase is structured the same way:

- **Goal** — what this phase delivers
- **Maps to PRD modules** — traceability
- **Depends on** — prior phases that must be complete
- **Database** — new tables / migrations introduced
- **SQL files** — named queries to author (raw SQL, per TRD §5.4)
- **API endpoints** — REST routes added
- **Workers / jobs** — async work introduced
- **Cross-cutting checks** — consent guard, RBAC, audit, error taxonomy hooks required
- **Tests** — mandatory tests before phase exits
- **Exit criteria** — measurable conditions to move on
- **Risks**

Phases are written in build order. Where two phases can run in parallel (different engineers), that is called out under **Parallelizable with**.

Effort is given in **engineer-weeks (EW)** as a rough planning unit. A team of 2 backend engineers running in parallel cuts wall-clock roughly in half, modulo dependencies. These are planning estimates, not commitments — refine per team and per spike.

---

## 2. Guiding Principles

Carried forward from the TRD and made explicit for build sequencing:

1. **Consent guard is built before any individual-data feature.** The PRD's consent enforcement master flow is the most important cross-cutting concern; it lands in Phase 1 and every later phase wires through it.
2. **Raw SQL only.** No ORM. Every query is a named `.sql` file with `pgtyped`-generated types. Established in Phase 0 and enforced by lint + CI.
3. **Build vertically per module.** Each phase delivers schema → SQL → repository → service → controller → worker (if any) → tests. No "schema-only" or "API-only" phases that leave half-built features.
4. **Workers and the API ship together.** A feature that emits events also ships the consumer. Avoids orphan jobs piling in queues.
5. **Audit and observability are not retrofits.** Audit-log writes are part of the same transaction as the action they record (Phase 1). Logs, metrics, and correlation IDs are wired in Phase 0.
6. **Feature flags from day one.** AI features, billing plan gates, and risky toggles ship behind flags so partial work can land in `main`.
7. **Migrations are expand/contract.** Zero-downtime deploys from the first migration onward; never combine a schema change with code that requires it in the same release.
8. **Plan-gating is graceful.** Plan-limit failures return structured errors (`PLAN_LIMIT_*`, `FEATURE_NOT_IN_PLAN`), never crashes.
9. **No source code content stored, ever.** Enforced at the ingestion boundary in Phase 4 and verified in tests.

---

## 3. Team, Roles and Conventions

### 3.1 Recommended team shape (v1)

A workable v1 backend team is **2–4 engineers**:

- **Backend lead** — architecture, consent guard, AI layer, code review
- **Backend engineer (data)** — ingestion, normalization, metrics, Commit Context Score
- **Backend engineer (product)** — auth, onboarding, settings, billing, notifications
- *(optional 4th)* **Backend engineer (reports/AI)** — reports, exports, AI insights

Plus shared platform roles (DevOps part-time, security review at gates).

### 3.2 Branching & code review

- Trunk-based development on `main` with short-lived feature branches.
- Required PR review (at least one approval; two for migrations, consent guard, billing).
- CI must pass: typecheck, lint, unit, integration, `pgtyped` regeneration clean.
- Migrations reviewed against the **expand/contract checklist** (§19).

### 3.3 Coding conventions

- TypeScript `strict: true`, `noUncheckedIndexedAccess: true`.
- One module per PRD bounded context; no cross-module DB access — only service calls.
- All SQL in `.sql` files under `sql/<module>/`; lint forbids template-string SQL.
- Every error thrown is an `AppError` subclass with a stable code (TRD §9.1).
- Every async route is wrapped by a global error filter.
- Every individual-data path passes through `ConsentGuard.assert()`.

### 3.4 Definition of "done" snapshot

A feature is done when: schema migrated, SQL written and typed, repository + service + controller landed, tests for happy + error + consent paths green, audit log entry confirmed, observability hooks emitting, docs updated, feature flag default decided.

Full DoD checklist in §25.

---

## 4. Critical Path and Sequencing

The critical path is **Foundation → Core Platform → Onboarding → Integrations → Ingestion → Metrics → AI → Reports**. Without these, nothing else delivers value.

Side paths (Notifications, Anomalies, Personal View, Team Health, Billing) attach to that spine and can be parallelized once their dependencies are in.

```
Phase 0  ─▶  Phase 1  ─▶  Phase 2  ─▶  Phase 3  ─▶  Phase 4  ─▶  Phase 5  ─▶  Phase 6  ─▶  Phase 7
Foundation   Core         Onboard      Git/Hooks    Ingest       Metrics      AI           Reports
                          │                                                   │            │
                          │                                                   ├─▶ Phase 8  Dashboard APIs
                          │                                                   │
                          │                                          Phase 9  Anomalies   (after 5,6)
                          │
                          ├─▶ Phase 11  Notifications  (after 1)
                          │
                          ├─▶ Phase 12  Settings/Admin (after 2)
                          │
                          ├─▶ Phase 13  Billing        (after 1, 2)
                          │
                          └─▶ Phase 15  Security/GDPR  (after 1)

Phase 10  Developer Personal   (after 5, 6, 9)
Phase 14  Reporting/Export     (after 7, 8)
Phase 16  Team Health          (after 5, 8)
Phase 17  Perf / Load / Launch (last)
```

Phases 8–16 have many opportunities to run in parallel once Phase 5 (metrics) and Phase 6 (AI) exist.

### 4.1 Rough timeline (2 engineers, sequential)

| Block | Phases | EW (sequential) |
|---|---|---|
| Foundation + Core | 0, 1 | 5 |
| Onboarding + Integrations | 2, 3 | 5 |
| Ingestion + Metrics + AI | 4, 5, 6 | 9 |
| Reports + Dashboards | 7, 8 | 5 |
| Anomalies + Personal + Notifications | 9, 10, 11 | 6 |
| Settings + Billing + Export | 12, 13, 14 | 6 |
| Security + Team Health + Launch | 15, 16, 17 | 6 |
| **Total (sequential, single engineer)** | | **~42 EW** |

With a 2–3 engineer team and parallel side-paths, wall-clock target is roughly **5–7 months** to a launch-quality v1.


---

## 5. Cross-Cutting Workstreams (run throughout)

These are not phases — they begin in Phase 0 and continue alongside every feature phase. They are owned by the team as a whole, with the lead accountable.

### 5.1 Error taxonomy & handling

The shared error code catalogue from TRD §9.1 ships in Phase 0 and grows with every phase. Every new endpoint adds its error codes to the catalogue; reviewers reject PRs that throw raw `Error` or strings.

### 5.2 Observability

Structured logging, correlation IDs, OpenTelemetry tracing, and Prometheus-style metrics are wired in Phase 0. Every new repository / service / worker emits a baseline metric (count, latency, error rate). Dashboards (Grafana) grow phase by phase.

### 5.3 Security review gates

- Threat model reviewed at end of Phases 1, 3, 4, 13, 15.
- Secret-scanning in CI from Phase 0.
- Dependency audit (npm audit + Snyk/Dependabot) weekly.
- DB role separation (API / worker / migration) enforced from Phase 0.

### 5.4 API contract management

OpenAPI 3 spec is authored alongside endpoints from Phase 1. The frontend types and the Flutter Dart client are **generated** from it — drift is a CI failure. Versioned at `/api/v1`.

### 5.5 Documentation

- ADRs (Architecture Decision Records) recorded for every non-trivial decision (e.g. choice of `postgres` vs `pg`, BullMQ deployment topology).
- Runbooks (deploy, restore from backup, rotate secrets, replay DLQ) written before launch.
- Internal product docs (consent state semantics, Commit Context Score math) maintained in-repo.

### 5.6 Test discipline

The consent enforcement test matrix is release-blocking from Phase 1 onward. Every new individual-data endpoint adds rows to it. Load tests start in Phase 4 (ingestion) and again in Phase 17.

---

## 6. Phase 0 — Foundation & Tooling

**Goal:** A repository, build pipeline, runtime skeleton, database, and observability that the team can develop against on day one of Phase 1. No product code yet — only the bones.

**Maps to PRD modules:** none (infrastructure).

**Depends on:** nothing.

**Effort:** ~2 EW.

**Parallelizable with:** nothing (must finish first).

### 6.1 Tasks

**Repository & tooling**

- Initialize monorepo (pnpm workspaces or Turborepo). Workspaces: `apps/api`, `apps/worker`, `packages/shared-types`, `packages/sql-runner`, `packages/test-utils`.
- TypeScript strict config; ESLint + Prettier; commit hooks (husky + lint-staged).
- Custom ESLint rule (or `eslint-plugin-security`) that forbids template-string SQL (`SELECT|INSERT|UPDATE|DELETE` inside backticks).
- Path aliases for clean intra-app imports.

**Runtime skeleton**

- Choose framework: **NestJS** (recommended for module isolation) or **Fastify** (lighter). Either is fine; the rest of this plan assumes NestJS module names but maps to Fastify plugins one-to-one.
- Bootstrap two processes: `api` (HTTP) and `worker` (BullMQ consumer host). Both share the `shared` and `db` packages.

**Database tooling**

- Postgres driver: choose `postgres` (postgres.js) or `pg`. **Recommendation: `postgres`** for its native parameter tagging and slightly better perf, unless the team prefers `pg`'s broader ecosystem.
- Connection pool wrapper exposing `query()`, `one()`, `many()`, `withTransaction(fn)`. Acquire/release in a `finally` for `pg`; postgres.js handles this natively.
- `pgtyped` configured to scan `**/sql/**/*.sql` and emit `<query>.types.ts` next to each `.sql` file.
- Migration tool: `node-pg-migrate` or `dbmate`. Migrations live in `db/migrations/NNNN_<name>.up.sql` and `.down.sql`.
- Initial migration creates an `app_meta` table (version, seeded_at) just to validate the chain.

**Redis & queues**

- Redis container in dev compose. ioredis client wrapper.
- BullMQ initialized with a default connection; create empty queue definitions: `ingestion`, `metrics`, `ai-insights`, `reports`, `notifications`, `billing`, `maintenance`.
- Worker host can register handlers per queue but starts with no handlers.

**Configuration & secrets**

- `config` module: loads env via Zod schema; fails fast on missing required values.
- Secrets vault adapter interface; v1 implementation reads from env, with a stubbed cloud adapter (AWS Secrets Manager / GCP Secret Manager) ready for staging.
- Environment matrix: `dev` (local), `test` (CI), `staging`, `production`.

**Observability**

- `pino` logger with JSON output; HTTP middleware injects `x-correlation-id` (generated if missing) and attaches it to the logger.
- OpenTelemetry SDK with OTLP exporter (target: any compatible backend in staging).
- `/healthz` (liveness) and `/readyz` (readiness — checks Postgres and Redis) endpoints.
- `/metrics` endpoint with `prom-client` exposing default Node + HTTP histograms.

**CI/CD baseline**

- GitHub Actions (or GitLab CI) pipeline: install → typecheck → lint → unit tests → integration tests (with Postgres + Redis services) → build.
- Migration step in deploy pipeline (gated, idempotent).
- Container build for both `api` and `worker`.

**Testing scaffolding**

- Jest or Vitest configured for unit; integration tests use a `testcontainers`-managed Postgres + Redis (or compose-managed in CI).
- A `db-fixture` helper that creates a fresh schema per test file, runs migrations, then drops.

### 6.2 Exit criteria

- A freshly-cloned repo: `pnpm install && pnpm dev` brings up api + worker + Postgres + Redis on localhost.
- `pnpm migrate` applies migrations cleanly; `pnpm migrate:down` reverses them.
- `pnpm sql:typegen` regenerates `.types.ts` files from `.sql` (even though no real queries exist yet — uses a trivial seeded query).
- CI runs green on an empty PR.
- `/healthz`, `/readyz`, `/metrics` return 200 in staging.
- Logger output is JSON with `x-correlation-id` propagated.

### 6.3 Risks

- **Driver/typegen friction.** If `pgtyped` setup is painful, time-box to 1 day; fallback to `kanel` row-type generation + hand-written param types.
- **Monorepo build times.** Turborepo cache should be enabled from the start.

---

## 7. Phase 1 — Core Platform (Auth, RBAC, Consent Guard, Audit)

**Goal:** Identity, authorization, and the consent enforcement layer — the foundation that every later feature depends on. After this phase, the system can authenticate users, enforce role-based access, and refuse individual-data access without consent.

**Maps to PRD modules:** 14 (Auth & Security), 11.8 (Audit Log), 1.3 / 14.7 (consent + access control matrix).

**Depends on:** Phase 0.

**Effort:** ~3 EW.

**Parallelizable with:** nothing (everything downstream needs this).

### 7.1 Database

```sql
-- 0001_users.up.sql
CREATE TABLE users (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email           CITEXT NOT NULL UNIQUE,
  full_name       TEXT NOT NULL,
  password_hash   TEXT,                  -- nullable for SSO-only users
  sso_provider    TEXT,                  -- 'google' | null
  totp_secret_enc TEXT,                  -- encrypted; null until 2FA enabled
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE password_history (
  user_id    UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  hash       TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
  -- last 5 enforced in application
);

CREATE TABLE sessions (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id       UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash    TEXT NOT NULL,
  device_label  TEXT,
  ip            INET,
  user_agent    TEXT,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_active   TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at    TIMESTAMPTZ NOT NULL,
  revoked_at    TIMESTAMPTZ
);

CREATE TABLE magic_links (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash  TEXT NOT NULL,
  expires_at  TIMESTAMPTZ NOT NULL,
  used_at     TIMESTAMPTZ
);

CREATE TABLE memberships (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id  UUID NOT NULL,                   -- FK added in Phase 2
  user_id       UUID NOT NULL REFERENCES users(id),
  role          TEXT NOT NULL CHECK (role IN ('admin','manager','developer')),
  status        TEXT NOT NULL CHECK (status IN ('invited','active','removed')),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, user_id)
);

CREATE TABLE consent_states (
  membership_id          UUID PRIMARY KEY REFERENCES memberships(id) ON DELETE CASCADE,
  state                  TEXT NOT NULL CHECK (state IN
                         ('not_invited','pending','accepted_no_consent','individual_consent','paused')),
  metrics_consent        BOOLEAN NOT NULL DEFAULT FALSE,
  ai_narrative_consent   BOOLEAN NOT NULL DEFAULT FALSE,
  updated_at             TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE audit_log (
  id             BIGSERIAL PRIMARY KEY,
  workspace_id   UUID,                            -- nullable for pre-workspace events
  actor_user_id  UUID REFERENCES users(id),
  action_type    TEXT NOT NULL,
  target_ref     TEXT,
  metadata       JSONB NOT NULL DEFAULT '{}',
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX audit_log_workspace_created_idx
  ON audit_log (workspace_id, created_at DESC);
```

### 7.2 SQL files (named)

`sql/auth/`:
- `find_user_by_email.sql`
- `insert_user.sql`
- `update_password_hash.sql`
- `insert_password_history.sql`
- `select_recent_password_hashes.sql` (last 5)
- `insert_session.sql`
- `find_active_session_by_token.sql`
- `revoke_session.sql`
- `revoke_other_sessions.sql`
- `insert_magic_link.sql`
- `consume_magic_link.sql`

`sql/membership/`:
- `find_membership.sql`
- `find_memberships_by_user.sql`
- `find_membership_with_consent.sql`

`sql/consent/`:
- `upsert_consent_state.sql`
- `find_consent_state.sql`

`sql/audit/`:
- `insert_audit_event.sql`
- `select_audit_for_workspace.sql`

### 7.3 API endpoints

```
POST   /api/v1/auth/register              # email+password
POST   /api/v1/auth/login                 # email+password (+ 2FA challenge if enabled)
POST   /api/v1/auth/logout
POST   /api/v1/auth/magic-link/request
POST   /api/v1/auth/magic-link/consume
GET    /api/v1/auth/sso/google/start
GET    /api/v1/auth/sso/google/callback
GET    /api/v1/auth/me                    # current user + memberships + active workspace
GET    /api/v1/sessions                   # list active sessions
DELETE /api/v1/sessions/:id               # revoke one
DELETE /api/v1/sessions                   # revoke all other
GET    /api/v1/audit                      # admin only; paginated
```

### 7.4 Cross-cutting components built in this phase

**`AuthGuard`** — verifies session token from httpOnly cookie (web) or Bearer token (mobile). Hydrates `req.user`, `req.memberships`, `req.activeMembership`. Rejects with `UNAUTHENTICATED` on missing/invalid; `SESSION_EXPIRED` on expiry.

**`RbacGuard(...allowedRoles)`** — checks `req.activeMembership.role` against allowed list. Rejects with `FORBIDDEN_ROLE` otherwise. Decorator-driven: `@Roles('admin','manager')`.

**`ConsentGuard`** — the cornerstone. Single service with:

```
assertCanView(viewer: Membership, subject: { membershipId }, scope: 'metrics' | 'ai_narrative'): 'full' | 'aggregate_only'
```

The guard is **never** bypassed. Returns either `'full'` (proceed with named individual data) or `'aggregate_only'` (caller must project to anonymous form). On `paused` or `not_invited`, throws `CONSENT_NOT_GRANTED`. On `tracking_paused`, throws `TRACKING_PAUSED`.

Every individual-data controller in later phases injects `ConsentGuard` and calls it before reading from any aggregate or insight repository.

**`AuditService.record(event)`** — writes audit entries inside the caller's DB transaction. The PRD requires audit on consent changes, role changes, integration events, setting changes, and report views.

**Error envelope middleware** — global filter converts thrown `AppError` to the standard JSON envelope; logs unexpected errors with the correlation ID.

### 7.5 Tests (release-blocking)

- **Consent decision matrix:** 5 states × 3 roles × 2 scopes = 30 cases, all asserted. This test file lives in `tests/consent/` and grows in every later phase.
- Password policy: length, classes, last-5 reuse.
- Magic link expiry (15 min) and single-use.
- Session 30-day remember-me vs 7-day default inactivity.
- Audit log written for every login, password change, session revocation.
- RBAC: developer cannot hit admin endpoints; manager cannot hit billing endpoints.

### 7.6 Exit criteria

- `POST /auth/register` creates a user, hashes password (Argon2id), writes audit.
- `POST /auth/login` returns a session cookie; subsequent `GET /auth/me` returns the user.
- The consent decision matrix test suite is green.
- An admin user can `GET /audit` and see paginated entries.
- RBAC denies developer access to admin/manager endpoints with `FORBIDDEN_ROLE`.

### 7.7 Risks

- **Consent guard misuse.** Most dangerous failure mode: a later phase reads individual data without calling the guard. **Mitigation:** repository contract — repositories that expose named individual data require a `ConsentDecision` parameter at the type level. PRs reviewers verify guard invocation.
- **Session storage choice.** Cookies vs Bearer split for web vs mobile must be decided now and documented.


---

## 8. Phase 2 — Workspace, Members, Onboarding

**Goal:** A user can create a workspace, configure it, invite members with explicit consent flows, create projects, and configure data privacy filters and report schedules. The PRD's onboarding flow (Module 1) is end-to-end functional except for Git integration.

**Maps to PRD modules:** 1.1 (workspace), 1.2 (admin profile), 1.3 (consent), 1.6 (members), 1.7 (projects), 1.8 (privacy filters), 1.9 (report schedule).

**Depends on:** Phase 1.

**Effort:** ~3 EW.

**Parallelizable with:** Phase 3 once the data model lands (different engineer can start on Git OAuth).

### 8.1 Database

```sql
-- 0002_workspaces.up.sql
CREATE TABLE workspaces (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  slug           TEXT NOT NULL UNIQUE,
  name           TEXT NOT NULL,
  timezone       TEXT NOT NULL,
  industry_tag   TEXT,
  logo_url       TEXT,
  retention_months SMALLINT NOT NULL DEFAULT 12 CHECK (retention_months BETWEEN 3 AND 24),
  working_days   SMALLINT[] NOT NULL DEFAULT '{1,2,3,4,5}',  -- ISO weekday
  daily_report_time  TIME NOT NULL DEFAULT '09:00',
  weekly_digest_day  SMALLINT NOT NULL DEFAULT 5,
  report_channels    TEXT[] NOT NULL DEFAULT '{email,in_app}',
  weekend_skip       BOOLEAN NOT NULL DEFAULT TRUE,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE memberships
  ADD CONSTRAINT memberships_workspace_fk
  FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE;

CREATE TABLE holiday_calendar (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id  UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  date          DATE NOT NULL,
  reason        TEXT,
  UNIQUE (workspace_id, date)
);

CREATE TABLE invitations (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id  UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  email         CITEXT NOT NULL,
  role          TEXT NOT NULL CHECK (role IN ('admin','manager','developer')),
  token_hash    TEXT NOT NULL,
  expires_at    TIMESTAMPTZ NOT NULL,
  accepted_at   TIMESTAMPTZ,
  revoked_at    TIMESTAMPTZ,
  created_by    UUID NOT NULL REFERENCES users(id),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, email)
);

CREATE TABLE projects (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id  UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  name          TEXT NOT NULL,
  status        TEXT NOT NULL DEFAULT 'active'
                CHECK (status IN ('active','archived','pending_delete')),
  delete_at     TIMESTAMPTZ,                      -- 30-day grace
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE project_members (
  project_id     UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  membership_id  UUID NOT NULL REFERENCES memberships(id) ON DELETE CASCADE,
  PRIMARY KEY (project_id, membership_id)
);

CREATE TABLE exclusion_rules (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id  UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  repository_id UUID,                              -- nullable = global
  type          TEXT NOT NULL CHECK (type IN ('path','extension','min_lines')),
  value         TEXT NOT NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE bot_accounts (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id  UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  identifier    TEXT NOT NULL,                     -- username or email
  UNIQUE (workspace_id, identifier)
);

CREATE TABLE leave_entries (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  membership_id UUID NOT NULL REFERENCES memberships(id) ON DELETE CASCADE,
  start_date    DATE NOT NULL,
  end_date      DATE NOT NULL,
  reason        TEXT,
  logged_by     UUID NOT NULL REFERENCES users(id)
);
```

### 8.2 SQL files

`sql/workspace/`:
- `insert_workspace.sql`, `find_workspace_by_slug.sql`, `update_workspace_settings.sql`, `delete_workspace.sql`
- `list_workspaces_for_user.sql`
- `insert_holiday.sql`, `list_holidays.sql`, `delete_holiday.sql`

`sql/invitations/`:
- `insert_invitation.sql`, `find_invitation_by_token.sql`, `mark_invitation_accepted.sql`, `revoke_invitation.sql`, `list_pending.sql`

`sql/projects/`:
- `insert_project.sql`, `update_project.sql`, `archive_project.sql`, `schedule_project_delete.sql`, `restore_project.sql`
- `list_projects.sql`, `add_project_member.sql`, `remove_project_member.sql`

`sql/privacy/`:
- `insert_exclusion_rule.sql`, `list_exclusion_rules.sql`, `delete_exclusion_rule.sql`
- `insert_bot_account.sql`, `list_bot_accounts.sql`

`sql/leave/`:
- `insert_leave.sql`, `list_leave_in_range.sql`, `delete_leave.sql`

### 8.3 API endpoints

```
POST   /api/v1/workspaces                        # create
GET    /api/v1/workspaces/:id
PATCH  /api/v1/workspaces/:id                    # name, timezone, retention, schedule, channels
DELETE /api/v1/workspaces/:id                    # typed confirmation, triggers export
POST   /api/v1/workspaces/:id/logo               # multipart upload, store in S3
GET    /api/v1/workspaces/:id/holidays
POST   /api/v1/workspaces/:id/holidays
DELETE /api/v1/holidays/:id

POST   /api/v1/workspaces/:id/invitations        # single or CSV array
GET    /api/v1/workspaces/:id/invitations
POST   /api/v1/invitations/:token/accept         # public, by invite token
DELETE /api/v1/invitations/:id                   # revoke

GET    /api/v1/workspaces/:id/members
PATCH  /api/v1/memberships/:id                   # role change (Admin)
DELETE /api/v1/memberships/:id                   # remove (data retained)

POST   /api/v1/memberships/:id/consent           # developer-only: grant/revoke/pause
GET    /api/v1/memberships/:id/consent

POST   /api/v1/workspaces/:id/projects
PATCH  /api/v1/projects/:id
DELETE /api/v1/projects/:id                      # archives + schedules delete in 30 days
POST   /api/v1/projects/:id/restore
POST   /api/v1/projects/:id/members              # assign
DELETE /api/v1/projects/:id/members/:membershipId

POST   /api/v1/workspaces/:id/exclusions
DELETE /api/v1/exclusions/:id
POST   /api/v1/workspaces/:id/bot-accounts
DELETE /api/v1/bot-accounts/:id

POST   /api/v1/memberships/:id/leave             # admin or developer per PRD open item
GET    /api/v1/memberships/:id/leave
DELETE /api/v1/leave/:id
```

### 8.4 Cross-cutting hooks

- Every `POST/PATCH/DELETE` writes an audit log entry in the same transaction.
- Invitation acceptance creates the membership in `invited` state and the `consent_states` row in `pending`; consent moves to `accepted_no_consent` or `individual_consent` based on the developer's choice during onboarding (PRD 1.3).
- Pausing tracking sets `consent_states.state = 'paused'`; the ingestion layer (Phase 4) will check this before persisting any new event.
- Workspace slug generated server-side (kebab-case + uniqueness check + suffix on collision).

### 8.5 Workers / jobs

- **Invitation email send** (queue `notifications`): templated email; failures retried 3×.
- **Workspace delete job:** typed confirmation triggers an export package (deferred to Phase 14 implementation; Phase 2 stubs the endpoint with `501` or queues a placeholder).
- **Project hard-delete:** scheduled job runs daily, deletes projects whose `delete_at < now()`.

### 8.6 Tests

- Invite via CSV with mixed valid/invalid rows: valid invited, invalid returned in 207-style response with row-level errors.
- A developer can change their own consent; an admin cannot override (returns `403`).
- Consent state transitions are logged to audit with timestamp.
- Project with repos assigned to multiple projects (PRD allows many-to-many) — confirm cascade behaviour.
- Archive then restore project within 30 days; after 30 days, scheduled delete removes.

### 8.7 Exit criteria

- A new user can: register → create workspace → invite members → members accept → set consent → create project → assign repos (placeholder until Phase 3) and members → configure schedule + exclusions.
- The PRD's Module 1 master flow (onboarding) is reproducible in a smoke test except for Git connection.
- Audit log contains a row per consent change with `actor_user_id` matching the developer.

### 8.8 Risks

- **PRD open item:** leave entry ownership (admin vs developer-only). Decision needed before this phase ships. If undecided, **default to "developer-only" with admin reading**, which is the more privacy-preserving choice and aligns with PRD tone.
- **CSV invite UX edge cases:** duplicate emails across CSVs, role typos. Define clear error codes.

---

## 9. Phase 3 — Git Integration & Webhook Receiver

**Goal:** Admin connects GitHub and/or GitLab (OAuth/PAT), selects repositories, the system auto-registers webhooks, and the receiver endpoint accepts (but does not yet process) webhook payloads. Health badges work; manual reconnect works.

**Maps to PRD modules:** 1.4 (Git connection), 1.5 (repo selection), 2.1 (webhook registration), 2.4 (sync status).

**Depends on:** Phase 2.

**Effort:** ~2 EW.

**Parallelizable with:** Phase 11 (notifications scaffold).

### 9.1 Database

```sql
-- 0003_integrations.up.sql
CREATE TABLE integrations (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id  UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  platform      TEXT NOT NULL CHECK (platform IN ('github','gitlab')),
  scope         TEXT NOT NULL CHECK (scope IN ('org','group','personal')),
  external_account_id TEXT NOT NULL,           -- org/group/user ID on platform
  token_ref     TEXT NOT NULL,                  -- pointer into secrets vault
  health        TEXT NOT NULL DEFAULT 'connected'
                CHECK (health IN ('connected','token_expired','webhook_error','disconnected')),
  installed_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_health_check TIMESTAMPTZ
);

CREATE TABLE repositories (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id    UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  integration_id  UUID NOT NULL REFERENCES integrations(id) ON DELETE CASCADE,
  platform        TEXT NOT NULL,
  external_id     TEXT NOT NULL,
  name            TEXT NOT NULL,                  -- "owner/repo"
  is_archived     BOOLEAN NOT NULL DEFAULT FALSE,
  monitored       BOOLEAN NOT NULL DEFAULT FALSE,
  last_sync_at    TIMESTAMPTZ,
  health          TEXT NOT NULL DEFAULT 'healthy'
                  CHECK (health IN ('healthy','degraded','failed')),
  UNIQUE (integration_id, external_id)
);

CREATE TABLE webhooks (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  repository_id   UUID NOT NULL REFERENCES repositories(id) ON DELETE CASCADE,
  external_id     TEXT,                            -- platform's hook ID
  secret_ref      TEXT NOT NULL,                   -- vault pointer
  status          TEXT NOT NULL DEFAULT 'active',
  last_delivery_at TIMESTAMPTZ,
  failure_count   INT NOT NULL DEFAULT 0
);

CREATE TABLE project_repos (
  project_id      UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  repository_id   UUID NOT NULL REFERENCES repositories(id) ON DELETE CASCADE,
  PRIMARY KEY (project_id, repository_id)
);

CREATE TABLE git_identities (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  membership_id   UUID NOT NULL REFERENCES memberships(id) ON DELETE CASCADE,
  platform        TEXT NOT NULL CHECK (platform IN ('github','gitlab')),
  username        TEXT NOT NULL,
  UNIQUE (platform, username)
);

CREATE TABLE webhook_failures (
  id              BIGSERIAL PRIMARY KEY,
  repository_id   UUID REFERENCES repositories(id) ON DELETE SET NULL,
  event_type      TEXT,
  failure_reason  TEXT,
  retry_count     INT NOT NULL DEFAULT 0,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
```

### 9.2 SQL files

`sql/integrations/`:
- `insert_integration.sql`, `update_integration_health.sql`, `disconnect_integration.sql`, `list_integrations.sql`

`sql/repositories/`:
- `bulk_upsert_repositories.sql`, `set_monitored.sql`, `list_repositories.sql`, `update_repo_health.sql`, `update_last_sync.sql`

`sql/webhooks/`:
- `insert_webhook.sql`, `find_webhook_by_repo.sql`, `mark_webhook_failed.sql`, `increment_failure_count.sql`

`sql/git_identities/`:
- `insert_identity.sql`, `list_identities_for_membership.sql`, `find_membership_by_identity.sql`

### 9.3 API endpoints

```
GET    /api/v1/workspaces/:id/integrations
POST   /api/v1/integrations/github/oauth/start
GET    /api/v1/integrations/github/oauth/callback
POST   /api/v1/integrations/gitlab/oauth/start
GET    /api/v1/integrations/gitlab/oauth/callback
POST   /api/v1/integrations/gitlab/pat               # PAT-based fallback
POST   /api/v1/integrations/:id/reconnect
DELETE /api/v1/integrations/:id                       # disconnect

GET    /api/v1/integrations/:id/repositories          # list available
POST   /api/v1/integrations/:id/repositories/sync     # refresh list from platform
PATCH  /api/v1/repositories/:id                       # toggle monitored, archived include

POST   /api/v1/memberships/:id/git-identities         # link username
DELETE /api/v1/git-identities/:id

POST   /api/v1/webhooks/github                        # webhook receiver (public, secret-validated)
POST   /api/v1/webhooks/gitlab                        # webhook receiver (public, token-validated)

POST   /api/v1/repositories/:id/resync                # manual trigger
GET    /api/v1/integrations/:id/health
```

### 9.4 Webhook receiver behaviour

The receiver is **critical infrastructure** (PRD: lost webhook = lost data). Behaviour:

1. Validate signature using the per-webhook secret stored in vault. On failure → return `401`, log to `webhook_failures` with reason `signature_invalid`.
2. Insert raw payload into `raw_events` (table created in Phase 4) — for now, a placeholder table.
3. Enqueue an `ingestion.normalize` job (Phase 4 implements the handler).
4. Return `200` within a tight latency budget (target < 200 ms p95).

For Phase 3 the receiver just stores the raw payload and ACKs — actual normalization lands in Phase 4.

### 9.5 Workers

- **Token expiry watcher** (`maintenance` queue, hourly): checks integration health, marks `token_expired`, enqueues admin notification.
- **Webhook registration job:** on `monitored = true`, registers a webhook via the platform API; on failure retries 3× with exponential backoff, then marks `webhook_error` and enqueues admin notification.
- **Polling fallback job:** scheduled every 15–60 min per workspace config (Phase 4 wires this for actual ingestion).

### 9.6 Tests

- Signature validation: known-good GitHub HMAC, known-bad rejected.
- Repository list reflects platform state (mock the API).
- Re-auth flow: expired token triggers re-OAuth, integration health flips to `connected` after.
- Disconnect: webhooks deregistered on platform, repos remain in DB with historical data flag (no destructive delete).
- Git identity collision: two memberships claiming the same username → `409 CONFLICT`.

### 9.7 Exit criteria

- Admin connects GitHub OAuth and sees repos. Selects repos → webhooks auto-registered.
- A test webhook POST passes signature check and lands in `raw_events`.
- Integration health badges update accurately when token revoked on platform side.

### 9.8 Risks

- **GitHub App vs OAuth App.** GitHub App is preferred long-term (per-repo perms, higher rate limits). Decide before Phase 3 starts; this affects OAuth flow and webhook registration endpoint.
- **GitLab self-hosted.** PRD doesn't require it for v1, but design integration to allow base URL override later.
- **Webhook receiver availability.** Plan for redundant deployment + a fast in-memory queue write before DB persistence is acceptable if DB is briefly unreachable.


---

## 10. Phase 4 — Ingestion & Normalization Pipeline

**Goal:** Webhook payloads and historical backfill flow through a normalization pipeline, are deduplicated, classified by the AI commit-classification call, and land in the `commits` / `normalized_events` tables ready for metric computation. Force-push handling, holiday-aware suppression, and the "no source code stored" rule are enforced.

**Maps to PRD modules:** 2 (all sub-sections).

**Depends on:** Phase 3.

**Effort:** ~4 EW. The single largest data-engineering chunk in the project.

**Parallelizable with:** Phase 13 (billing) — different engineer.

### 10.1 Database

```sql
-- 0004_events.up.sql
CREATE TABLE raw_events (
  id                BIGSERIAL,
  workspace_id      UUID NOT NULL,
  repository_id     UUID NOT NULL,
  platform          TEXT NOT NULL,
  external_event_id TEXT NOT NULL,
  event_type        TEXT NOT NULL,
  payload           JSONB NOT NULL,
  received_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (id, received_at)
) PARTITION BY RANGE (received_at);

-- Initial monthly partitions created by migration; future partitions
-- created by the maintenance job.
CREATE TABLE raw_events_y2026m01 PARTITION OF raw_events
  FOR VALUES FROM ('2026-01-01') TO ('2026-02-01');
-- ...repeat for subsequent months

CREATE INDEX raw_events_workspace_received_idx
  ON raw_events (workspace_id, received_at DESC);

CREATE TABLE normalized_events (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id        UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  repository_id       UUID NOT NULL REFERENCES repositories(id) ON DELETE CASCADE,
  author_membership_id UUID REFERENCES memberships(id),
  external_event_id   TEXT NOT NULL,
  event_type          TEXT NOT NULL,
  occurred_at         TIMESTAMPTZ NOT NULL,           -- workspace tz applied
  occurred_local_date DATE NOT NULL,                  -- precomputed for date-based aggregates
  payload_ref         BIGINT NOT NULL,                -- raw_events.id
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX normalized_events_dedup_idx
  ON normalized_events (external_event_id, author_membership_id, occurred_at);

CREATE INDEX normalized_events_workspace_date_idx
  ON normalized_events (workspace_id, occurred_local_date);

CREATE TABLE commits (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  normalized_event_id UUID NOT NULL REFERENCES normalized_events(id) ON DELETE CASCADE,
  sha                 TEXT NOT NULL,
  message_length      INT NOT NULL,
  lines_added         INT NOT NULL,
  lines_removed       INT NOT NULL,
  files_added         INT NOT NULL,
  files_modified      INT NOT NULL,
  files_deleted       INT NOT NULL,
  files_renamed       INT NOT NULL,
  branch_target       TEXT,                            -- main/release/feature/hotfix/other
  intent_tag          TEXT,                            -- Feature/Bugfix/Refactor/Test/Docs/Chore
  intent_confidence   REAL,                            -- 0..1
  intent_low_confidence BOOLEAN NOT NULL DEFAULT FALSE,
  intent_overridden_by UUID REFERENCES users(id),      -- admin override
  issue_ref           BOOLEAN NOT NULL DEFAULT FALSE,
  is_force_push       BOOLEAN NOT NULL DEFAULT FALSE,
  is_revert           BOOLEAN NOT NULL DEFAULT FALSE
);

CREATE INDEX commits_event_idx ON commits (normalized_event_id);

CREATE TABLE pull_requests (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id        UUID NOT NULL,
  repository_id       UUID NOT NULL,
  external_id         TEXT NOT NULL,
  author_membership_id UUID REFERENCES memberships(id),
  title               TEXT NOT NULL,
  state               TEXT NOT NULL,                    -- open/merged/closed
  opened_at           TIMESTAMPTZ NOT NULL,
  merged_at           TIMESTAMPTZ,
  closed_at           TIMESTAMPTZ,
  cycle_time_seconds  INT,
  review_cycles       INT NOT NULL DEFAULT 0,
  reviewed            BOOLEAN NOT NULL DEFAULT FALSE,
  merged_without_review BOOLEAN NOT NULL DEFAULT FALSE,
  UNIQUE (repository_id, external_id)
);

CREATE TABLE pr_reviews (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  pr_id               UUID NOT NULL REFERENCES pull_requests(id) ON DELETE CASCADE,
  reviewer_membership_id UUID REFERENCES memberships(id),
  verdict             TEXT,
  submitted_at        TIMESTAMPTZ NOT NULL
);

CREATE TABLE pr_comments (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  pr_id               UUID NOT NULL REFERENCES pull_requests(id) ON DELETE CASCADE,
  commenter_membership_id UUID REFERENCES memberships(id),
  created_at          TIMESTAMPTZ NOT NULL
);

CREATE TABLE unresolved_authors (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id  UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  platform      TEXT NOT NULL,
  raw_identifier TEXT NOT NULL,                          -- email or username
  event_count   INT NOT NULL DEFAULT 1,
  first_seen    TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_seen     TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, platform, raw_identifier)
);
```

### 10.2 SQL files

`sql/ingestion/`:
- `insert_raw_event.sql`
- `insert_normalized_event.sql` (ON CONFLICT on dedup index → DO NOTHING)
- `insert_commit.sql`
- `upsert_pull_request.sql`
- `insert_pr_review.sql`
- `insert_pr_comment.sql`
- `upsert_unresolved_author.sql`
- `find_membership_by_git_identity.sql`
- `list_exclusion_rules_for_repo.sql`
- `find_open_partition_for_date.sql` (and `create_partition.sql` for the maintenance job)

### 10.3 Worker handlers (queue `ingestion`)

**`ingestion.normalize`** — consumes a `raw_events.id` reference:

1. Fetch raw payload.
2. Check `consent_states` for the resolved author: if `paused`, drop event (do not persist normalized form).
3. Map platform-specific fields to the unified schema.
4. Resolve author identity from `git_identities`; if missing, upsert `unresolved_authors` and continue with `author_membership_id = NULL`.
5. Apply exclusion rules: paths, extensions, min-line threshold (default 1).
6. Enforce "no source code" rule: strip any code/diff content from payload before persisting — only metadata.
7. Compute `occurred_local_date` using workspace timezone.
8. Insert into `normalized_events` with `ON CONFLICT DO NOTHING` for dedup.
9. Branch by event type → insert into `commits` / `pull_requests` / `pr_reviews` / `pr_comments`.
10. For commits: detect force-push, revert; enqueue `ingestion.classify` for AI intent tagging.
11. Emit `metrics.recompute` job referencing affected aggregates.

**`ingestion.classify`** — AI commit classification:

1. Send commit message to LLM provider (interface defined in Phase 6, stubbed in Phase 4 with a deterministic placeholder).
2. Store intent tag + confidence on `commits`.
3. Mark `intent_low_confidence = true` if below threshold.

**`ingestion.backfill`** — historical pull:

1. Triggered on first repo `monitored = true` or admin manual.
2. Paginates platform API for last N days (30/60/90 per config).
3. Throttles to stay within rate limits (sliding window).
4. Each fetched event goes through the same `normalize` path.
5. Progress recorded on `repositories.last_sync_at` and a `backfill_progress` table (optional, for UI).

**`ingestion.poll`** — fallback polling:

1. Scheduled every 15–60 min per workspace.
2. Fetches "since `last_sync_at`" per repo.
3. Same normalize path.

**`maintenance.partition`** — daily:

1. Creates next month's `raw_events_*` partition if missing.
2. Drops partitions past retention.

### 10.4 Anomaly hooks (lightweight in this phase)

- **Force push** detected → write to a `pending_anomalies` queue for Phase 9. For now, just log + flag the commit.
- **Critical event** → emit notification request (Phase 11 consumer).

### 10.5 Tests

- **Idempotency:** replay the same webhook payload 5×; only one `normalized_events` row exists.
- **Consent paused:** payload arrives for paused developer → not persisted; counter metric increments.
- **No source code:** craft a payload with diff content; assert payload stripped before persistence (regex check on `payload` JSONB).
- **Exclusion rules:** path-excluded file changes don't count toward `lines_added`; extension exclusion respected.
- **Timezone:** event at 23:30 UTC for an IST workspace → `occurred_local_date` correctly computed as next day.
- **Backfill:** mock API returning 95 days for a 90-day config → exactly 90 days ingested.
- **Identity resolution:** unresolved author increments `unresolved_authors.event_count`; subsequent identity link via admin retroactively attributes events (one-time backfill job).
- **Rate-limit handling:** API 429 triggers exponential backoff, job continues.

### 10.6 Exit criteria

- Pushing a commit to a connected repo lands rows in `raw_events`, `normalized_events`, and `commits` within seconds.
- Force-push to a protected branch emits a critical anomaly notification (stub consumer).
- Backfill of a 90-day-old repo completes without rate-limit failures.
- Replay of last week's webhooks does not double-count.

### 10.7 Risks

- **Rate limits.** GitHub: 5000 req/hour authenticated; GitLab: similar. Backfill of a busy repo can blow this. Mitigation: per-integration token bucket + cooperative scheduling across workers.
- **Identity resolution drift.** Developers change usernames. Add an admin "merge identities" tool late in this phase.
- **Partition management.** A forgotten partition is a hard outage at month boundary. Maintenance job must run with alerting on failure.

---

## 11. Phase 5 — Metrics Engine + Commit Context Score

**Goal:** Every metric in PRD Module 3 is computed and stored, including the proprietary **Commit Context Score**. Dashboards (Phase 8) and reports (Phase 7) read from these pre-computed aggregates.

**Maps to PRD modules:** 3 (all sub-sections).

**Depends on:** Phase 4.

**Effort:** ~3 EW. Most of the complexity is in the score sub-computations and getting the time-window math right.

**Parallelizable with:** Phase 6 (AI) once interfaces are agreed.

### 11.1 Database

```sql
-- 0005_metrics.up.sql
CREATE TABLE dev_daily_aggregates (
  membership_id   UUID NOT NULL REFERENCES memberships(id) ON DELETE CASCADE,
  workspace_id    UUID NOT NULL,
  date            DATE NOT NULL,
  commits         INT NOT NULL DEFAULT 0,
  lines_added     INT NOT NULL DEFAULT 0,
  lines_removed   INT NOT NULL DEFAULT 0,
  files_touched   INT NOT NULL DEFAULT 0,
  repos_touched   INT NOT NULL DEFAULT 0,
  projects_touched INT NOT NULL DEFAULT 0,
  first_commit_at TIMESTAMPTZ,
  last_commit_at  TIMESTAMPTZ,
  prs_opened      INT NOT NULL DEFAULT 0,
  prs_merged      INT NOT NULL DEFAULT 0,
  reviews_given   INT NOT NULL DEFAULT 0,
  comments_made   INT NOT NULL DEFAULT 0,
  avg_msg_len     REAL,
  intent_distribution JSONB NOT NULL DEFAULT '{}',
  PRIMARY KEY (membership_id, date)
);

CREATE INDEX dev_daily_workspace_date_idx
  ON dev_daily_aggregates (workspace_id, date);

CREATE TABLE dev_weekly_aggregates (
  membership_id   UUID NOT NULL REFERENCES memberships(id) ON DELETE CASCADE,
  workspace_id    UUID NOT NULL,
  week_start      DATE NOT NULL,        -- Monday
  commits         INT NOT NULL DEFAULT 0,
  lines_added     INT NOT NULL DEFAULT 0,
  lines_removed   INT NOT NULL DEFAULT 0,
  active_days     SMALLINT NOT NULL DEFAULT 0,
  consistency_score REAL,
  busiest_day     DATE,
  busiest_project_id UUID,
  busiest_repo_id UUID,
  streak_count    INT NOT NULL DEFAULT 0,
  intent_distribution JSONB NOT NULL DEFAULT '{}',
  PRIMARY KEY (membership_id, week_start)
);

CREATE TABLE project_aggregates (
  project_id      UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  workspace_id    UUID NOT NULL,
  period_type     TEXT NOT NULL CHECK (period_type IN ('day','week')),
  period_start    DATE NOT NULL,
  commits         INT NOT NULL DEFAULT 0,
  lines_changed   INT NOT NULL DEFAULT 0,
  active_contributors INT NOT NULL DEFAULT 0,
  prs_opened      INT NOT NULL DEFAULT 0,
  prs_merged      INT NOT NULL DEFAULT 0,
  prs_closed      INT NOT NULL DEFAULT 0,
  avg_pr_cycle_seconds INT,
  oldest_open_pr_days INT,
  concentration_index REAL,             -- % commits from top contributor
  intent_distribution JSONB NOT NULL DEFAULT '{}',
  PRIMARY KEY (project_id, period_type, period_start)
);

CREATE TABLE team_aggregates (
  workspace_id    UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  period_type     TEXT NOT NULL CHECK (period_type IN ('day','week')),
  period_start    DATE NOT NULL,
  commits         INT NOT NULL DEFAULT 0,
  lines_changed   INT NOT NULL DEFAULT 0,
  active_members  INT NOT NULL DEFAULT 0,
  inactive_members INT NOT NULL DEFAULT 0,
  bus_factor      INT,
  collaboration_density REAL,
  pr_merge_rate   REAL,
  avg_pr_cycle_seconds INT,
  PRIMARY KEY (workspace_id, period_type, period_start)
);

CREATE TABLE commit_context_scores (
  membership_id   UUID NOT NULL REFERENCES memberships(id) ON DELETE CASCADE,
  workspace_id    UUID NOT NULL,
  date            DATE NOT NULL,                        -- score "as of" this day
  score           REAL NOT NULL,
  consistency     REAL NOT NULL,
  depth           REAL NOT NULL,
  message_quality REAL NOT NULL,
  review_participation REAL NOT NULL,
  spread          REAL NOT NULL,
  weights_used    JSONB NOT NULL,                       -- snapshot at compute time
  trend_7d        REAL,
  trend_30d       REAL,
  computed_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (membership_id, date)
);

CREATE TABLE score_weights (
  workspace_id        UUID PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
  consistency_w       REAL NOT NULL DEFAULT 0.25,
  depth_w             REAL NOT NULL DEFAULT 0.20,
  message_quality_w   REAL NOT NULL DEFAULT 0.20,
  review_participation_w REAL NOT NULL DEFAULT 0.20,
  spread_w            REAL NOT NULL DEFAULT 0.15,
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT now()
  -- CHECK constraint validates sum = 1.0 in application
);
```

### 11.2 SQL files

`sql/metrics/`:
- `upsert_dev_daily.sql`, `select_dev_daily_range.sql`
- `upsert_dev_weekly.sql`, `select_dev_weekly_range.sql`
- `upsert_project_aggregate.sql`, `upsert_team_aggregate.sql`
- `compute_consistency_subscore.sql`   -- input: 14-day commit dates → output: 0..100
- `compute_depth_subscore.sql`
- `compute_review_participation_subscore.sql`
- `compute_spread_subscore.sql`
- `select_messages_for_quality_assessment.sql`
- `upsert_commit_context_score.sql`
- `select_score_trend.sql`

### 11.3 Computation logic

Each sub-score is a self-contained pure function in the metrics service, fed by a SQL query that returns the needed inputs. **Targets and exact formulas are PRD open items (Appendix A)**; this phase implements parameterized formulas with the defaults below and exposes weights as workspace-configurable.

| Sub-score | Weight (default) | Input | Sketch |
|---|---|---|---|
| Consistency | 0.25 | 14-day distribution of active days | `1 - normalized_stddev(days_with_commits)` mapped to 0..100; rewards even spread |
| Depth | 0.20 | Avg lines/commit over window | Inverted U-curve: peak at e.g. 50–300 lines, penalizes ≤5 and ≥1000 |
| Message Quality | 0.20 | Last N commit messages (AI assessed) | LLM rubric returning 0..100; cached per message |
| Review Participation | 0.20 | `reviews_given / max(prs_authored, 1)` over window | Clamped, normalized to 0..100 |
| Spread | 0.15 | Distinct files / total commits, distinct top-level dirs | Higher diversity → higher score |

**Trigger model:**

- After each `dev_daily_aggregate` update for a developer, enqueue `metrics.recompute_score` for that membership.
- The job reads the trailing 14-day window from `dev_daily_aggregates` + relevant `commits` records, computes sub-scores, and upserts into `commit_context_scores` for today's date.
- 7-day and 30-day trends computed as deltas to score values N days ago.

### 11.4 Bus factor & collaboration density

- **Bus factor:** number of members responsible for 80% of commits in the period. Compute via SQL window function: sort developers by commits desc, cumulative share, count developers until 80%.
- **Collaboration density:** count of distinct (reviewer, author) pairs where reviewer != author, over the period.

### 11.5 Visibility (enforced at read time)

Scores are computed for **all** developers (regardless of consent — the data is there for when consent is granted). Visibility is enforced by Phase 8 dashboard endpoints and Phase 7 reports calling `ConsentGuard.assertCanView()`. Per PRD 3.6:

- Developer: always sees full breakdown (Transparency Mode in Phase 10).
- Manager: score trend always visible; sub-score breakdown only with individual consent.

### 11.6 Tests

- Deterministic fixtures: a known set of 14 days of commits → expected score within ±0.5 of a hand-computed value.
- Weight changes: changing weights and recomputing produces a different score in the expected direction.
- Edge cases: fewer than 3 active days → score not computed (returns null), per PRD 4.2.
- Bus factor: synthetic 10-developer team with 80% concentration in 2 devs → bus_factor = 2.
- Performance: computing scores for 20 developers over 14-day window completes in < 5 s on test data.

### 11.7 Exit criteria

- After Phase 4 ingestion of a week of data, all aggregate tables populate.
- `commit_context_scores` shows a non-null score for active developers with ≥3 active days.
- Manager can fetch a developer's score trend (Phase 8 endpoint stubbed) but receives `CONSENT_NOT_GRANTED` when requesting sub-scores without consent.

### 11.8 Risks

- **Default weights need product sign-off** before launch (PRD open item 3.6). Build behind a "weights v1" snapshot recorded in `weights_used` so recomputes are reproducible.
- **AI message-quality cost.** Per-commit LLM call is expensive at scale. Mitigations: cache by message hash, batch where the provider supports it, fall back to a heuristic (length + structure) if the AI is unavailable so the score never blocks on AI outage.


---

## 12. Phase 6 — AI Layer (Provider-Agnostic)

**Goal:** A clean provider-agnostic interface that handles commit classification, daily/weekly insights, the developer weekly narrative, forecasting, and the manager NL query — all with versioned prompts, server-side keys, confidence handling, and consent-aware data scoping.

**Maps to PRD modules:** 4 (all sub-sections), 2.6 (classification).

**Depends on:** Phase 5 (insights need metrics); the classification stub from Phase 4 is replaced by the real provider in this phase.

**Effort:** ~3 EW.

**Parallelizable with:** Phase 7 (reports) — different engineer, since reports consume AI output.

### 12.1 The LLM provider interface

A single TypeScript interface — the only place LLM concerns live:

```ts
interface LLMProvider {
  classifyCommit(input: { message: string, fileHints?: string[] }): Promise<CommitClassification>
  generateDeveloperInsight(ctx: DeveloperInsightContext): Promise<Insight[]>
  generateProjectInsight(ctx: ProjectInsightContext): Promise<Insight[]>
  generateTeamInsight(ctx: TeamInsightContext): Promise<Insight[]>
  generateWeeklyNarrative(ctx: NarrativeContext): Promise<NarrativeResult>
  assessMessageQuality(messages: string[]): Promise<number[]>     // 0..100 per message
  forecastProjectPace(ctx: ProjectForecastContext): Promise<Forecast>
  answerNLQuery(query: string, scopedData: ScopedQueryData): Promise<NLAnswer>
}
```

Adapters live in `modules/ai/providers/`. Active provider is set in workspace config (defaults to global system config). **No client ever sees an API key.** All calls are server-side from worker processes.

### 12.2 Database

```sql
-- 0006_ai.up.sql
CREATE TABLE prompt_templates (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  key           TEXT NOT NULL,                         -- 'developer_insight', 'narrative', etc
  version       INT NOT NULL,
  body          TEXT NOT NULL,
  active        BOOLEAN NOT NULL DEFAULT TRUE,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (key, version)
);

CREATE TABLE insights (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id  UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  subject_type  TEXT NOT NULL CHECK (subject_type IN ('developer','project','team')),
  subject_id    UUID NOT NULL,
  type          TEXT NOT NULL CHECK (type IN ('recognition','flag','suggestion','anomaly')),
  severity      TEXT NOT NULL CHECK (severity IN ('info','warning','critical')),
  body          TEXT NOT NULL,
  confidence    TEXT NOT NULL CHECK (confidence IN ('high','medium','low')),
  source_data_ref JSONB NOT NULL,                      -- link to the data that triggered
  prompt_key    TEXT,
  prompt_version INT,
  manager_feedback TEXT,                                -- 'accurate','inaccurate', null
  feedback_at   TIMESTAMPTZ,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX insights_workspace_subject_idx
  ON insights (workspace_id, subject_type, subject_id, created_at DESC);

CREATE TABLE forecasts (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id  UUID NOT NULL,
  subject_type  TEXT NOT NULL CHECK (subject_type IN ('developer','project','team')),
  subject_id    UUID NOT NULL,
  kind          TEXT NOT NULL CHECK (kind IN ('pace','inactivity','pr_backlog')),
  result        JSONB NOT NULL,
  confidence    TEXT NOT NULL CHECK (confidence IN ('high','medium','low')),
  computed_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE nl_query_history (
  id                      UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  manager_membership_id   UUID NOT NULL REFERENCES memberships(id),
  query                   TEXT NOT NULL,
  response                JSONB NOT NULL,
  consent_decisions       JSONB,                        -- audit trail of who was redacted
  created_at              TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE message_quality_cache (
  message_hash  TEXT PRIMARY KEY,                       -- sha256 of message
  score         REAL NOT NULL,
  assessed_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
```

### 12.3 Worker handlers (queue `ai-insights`)

- **`ai.classify_commit`** — replaces the Phase 4 stub. Uses `message_quality_cache` semantics: cache classifications by message hash too.
- **`ai.daily_insights`** — runs after metrics complete. For each developer with ≥3 active days, builds context (week of aggregates + flagged patterns) and calls `generateDeveloperInsight`. Similar for projects and team. Persists `insights` rows.
- **`ai.weekly_narrative`** — Friday evening (per workspace config). Builds narrative context (full week of data + previous-week comparison) and persists. Tone-guardrail check: if the response contains disallowed phrases (configurable list), regenerate with a stricter prompt; if still bad after 2 retries, drop and log.
- **`ai.forecast`** — weekly. Computes pace/inactivity/PR backlog forecasts with confidence levels.

### 12.4 NL Query path

The PRD requires the NL query to respect consent **before** the LLM sees individual identities. The implementation:

1. Manager submits query.
2. Server parses intent (lightweight heuristics + LLM intent classification).
3. Server resolves the data scope (which projects/developers/dates).
4. **Consent guard scrubs** the resolved data:
   - Developers without consent are replaced with anonymous IDs (`dev_a`, `dev_b`) in the data passed to the LLM and in the final response.
   - Aggregates over non-consented developers are allowed.
5. LLM is called with **scrubbed** data — it never sees a non-consented developer's name.
6. Response is persisted with `consent_decisions` so the audit trail shows who was redacted.

### 12.5 API endpoints

```
GET    /api/v1/insights                              # filtered list
POST   /api/v1/insights/:id/feedback                 # mark accurate/inaccurate
GET    /api/v1/forecasts
POST   /api/v1/nl-query                              # manager-only
GET    /api/v1/nl-query/history                      # manager's own session

POST   /api/v1/admin/prompt-templates                # admin-only; new version
GET    /api/v1/admin/prompt-templates
POST   /api/v1/admin/prompt-templates/:id/activate
POST   /api/v1/admin/ai/test                         # admin diagnostic
```

### 12.6 Quality controls

- **Tone guardrail:** every generated narrative/insight passes through a regex + lightweight classifier check for non-constructive language. Failures regenerate with a stricter system prompt; persistent failures drop and log.
- **Confidence labels** in `forecasts.confidence` and `insights.confidence`; the dashboard reads these.
- **Source linkage:** `source_data_ref` JSONB stores the `(metric_key, period_start, period_end, value)` tuples that triggered the insight, enabling Transparency Mode in Phase 10.
- **Feedback loop:** `POST /insights/:id/feedback` records manager judgment; an analytics view ranks prompt versions by accuracy rate.

### 12.7 Cost controls

- Per-workspace rate budgets for AI calls; configurable.
- Hard daily cap with an alert at 80%.
- Message-quality cache by hash (committed messages repeat across cherry-picks).
- Batch classification where the provider supports it.
- Plan gating: Starter = team-level insights only; Growth = full. Enforced in the service layer before any provider call.

### 12.8 Tests

- Provider swap: switching the config from `provider-a` to `provider-b` is the only change required to redirect all AI calls; tested with two mock adapters.
- NL query consent scrubbing: a query that would name a non-consented developer returns anonymous IDs; `consent_decisions` audit row exists.
- Tone guardrail: a deliberately rude prompt forces a regenerate path; final output is constructive.
- Confidence labels propagate from provider response to API output.
- Insight feedback persists and is queryable.

### 12.9 Exit criteria

- Daily insights and weekly narratives generate from real data and respect plan gating.
- NL query handles a benchmark set of 20 representative questions correctly with consent enforcement intact.
- Switching the active provider is a config change with no code change (verified in CI by a smoke test against a mock second provider).

### 12.10 Risks

- **Provider downtime.** AI calls must degrade gracefully — classification falls back to "unclassified" with retry; insights skip rather than block reports.
- **Prompt regressions.** Treat prompt changes like code: version, A/B test against insight feedback metrics before activating.
- **Default provider choice** is a PRD open item (Appendix A) — decide before launch.

---

## 13. Phase 7 — Daily & Weekly Reports

**Goal:** Daily reports and weekly digests generate on the configured schedule for each workspace, with consent enforcement applied per section. Email + in-app delivery work. PDF export works.

**Maps to PRD modules:** 5 (daily), 6 (weekly).

**Depends on:** Phases 5, 6.

**Effort:** ~3 EW.

**Parallelizable with:** Phase 8 (dashboard APIs) — they share consent-aware projection logic.

### 13.1 Database

```sql
-- 0007_reports.up.sql
CREATE TABLE reports (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id  UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  type          TEXT NOT NULL CHECK (type IN ('daily','weekly')),
  period_date   DATE NOT NULL,                          -- daily: the day covered; weekly: Monday
  status        TEXT NOT NULL CHECK (status IN ('pending','generating','delivered','failed')),
  artifact_url  TEXT,                                    -- PDF in object storage
  metadata      JSONB NOT NULL DEFAULT '{}',
  generated_at  TIMESTAMPTZ,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, type, period_date)
);

CREATE TABLE report_sections (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  report_id     UUID NOT NULL REFERENCES reports(id) ON DELETE CASCADE,
  section_key   TEXT NOT NULL,                           -- 'header','per_member','aggregate','project','risk_flags'
  payload       JSONB NOT NULL,
  ordinal       INT NOT NULL
);

CREATE TABLE report_deliveries (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  report_id     UUID NOT NULL REFERENCES reports(id) ON DELETE CASCADE,
  user_id       UUID NOT NULL REFERENCES users(id),
  channel       TEXT NOT NULL CHECK (channel IN ('email','in_app')),
  status        TEXT NOT NULL CHECK (status IN ('pending','sent','failed','bounced')),
  attempted_at  TIMESTAMPTZ,
  delivered_at  TIMESTAMPTZ,
  error         TEXT
);
```

### 13.2 Worker handlers (queue `reports`)

- **`reports.daily.trigger`** — repeatable job per workspace at the configured `daily_report_time` in the workspace timezone. Inserts a `reports` row with status `pending`, enqueues `reports.daily.generate`.
- **`reports.daily.generate`** — for one workspace:
  1. Collect prior-day metrics from `dev_daily_aggregates`, `project_aggregates`, anomalies, AI insights.
  2. For each developer: call `ConsentGuard.assertCanView()`. Consented → full per-member section. Non-consented → contribute to the aggregate row only.
  3. Compose HTML and structured payload (`report_sections`).
  4. Render PDF (via `puppeteer` or `playwright`) and upload to object storage.
  5. Enqueue per-recipient deliveries.
- **`reports.weekly.trigger` / `reports.weekly.generate`** — same shape, with weekly aggregates and the AI narrative.
- **`reports.delivery`** — sends email via the transactional provider; tracks bounces; retries on transient failures.

### 13.3 Holiday / weekend handling

Per PRD 5.5, before generating:

- If today is a declared holiday for the workspace **and** there is zero activity → skip report.
- If a weekend and `weekend_skip = true` → if activity exists, hold and roll into Monday's report; if not, skip.
- For each developer on leave that day → suppress inactivity flags about them.

### 13.4 SQL files

`sql/reports/`:
- `insert_report.sql`, `update_report_status.sql`, `select_report.sql`, `list_reports_for_workspace.sql`
- `insert_report_section.sql`, `select_sections_for_report.sql`
- `insert_delivery.sql`, `update_delivery_status.sql`

`sql/reports/aggregates/`:
- `select_team_for_date.sql`
- `select_consented_developer_aggregates.sql`
- `select_nonconsented_developer_rollup.sql`
- `select_project_summary_for_date.sql`
- `select_risk_flags_for_date.sql`

### 13.5 API endpoints

```
GET    /api/v1/reports                              # list with filters
GET    /api/v1/reports/:id                          # full report payload
GET    /api/v1/reports/:id/pdf                      # signed URL to PDF
POST   /api/v1/reports/:id/resend                   # admin only
POST   /api/v1/admin/reports/regenerate             # admin only, single day or range
```

### 13.6 Email templates

- HTML email with inline-rendered charts (server-side chart-to-image; use `chartjs-node-canvas` or pre-render via headless browser).
- Plain-text fallback.
- Branding: workspace logo from object storage.
- Per-channel preferences honoured (Phase 11 implements full prefs).

### 13.7 Tests

- Daily report for a workspace with 5 developers, 3 consented: per-member sections appear for 3, aggregate row covers 2 with no names visible.
- Holiday declared → no report generated; no notification.
- Manager on PTO, developer not consented → AI narrative still generated for developer (they receive it), manager does not.
- Idempotency: re-running `reports.daily.generate` for the same workspace/date does not produce duplicates.
- PDF export fidelity: rendered PDF passes a snapshot test on a fixed fixture.

### 13.8 Exit criteria

- A workspace with seeded data produces a daily report at the configured time, delivered by email, with consent enforcement visible.
- Weekly digest delivered Friday; contains the AI narrative for each developer (developer receives own; manager only for consented).
- PDF downloads via signed S3 URL.
- Failure of one delivery does not block others; the report row reflects partial-delivery status.

### 13.9 Risks

- **Timezone scheduling bugs.** Daylight saving transitions; workspaces in unusual TZs. Mitigation: use `luxon` or `date-fns-tz`; schedule via per-workspace cron-like expressions resolved at trigger time.
- **PDF rendering memory.** Headless browser pools must be sized carefully; consider a separate worker pool for PDF jobs.


---

## 14. Phase 8 — KPI Dashboard APIs

**Goal:** All read endpoints feeding the manager/admin dashboards (Module 7) — team KPIs, individual KPIs (with consent enforcement), project KPIs, comparative views, leaderboard, "Today's Pulse" — backed by pre-computed aggregates and Redis caching.

**Maps to PRD modules:** 7 (all sub-sections).

**Depends on:** Phases 5 (metrics), 6 (insights for Today's Pulse).

**Effort:** ~2 EW.

**Parallelizable with:** Phase 9, 10, 11.

### 14.1 Database

```sql
-- 0008_dashboard.up.sql
CREATE TABLE saved_layouts (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id         UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  workspace_id    UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  name            TEXT NOT NULL,
  config          JSONB NOT NULL,
  is_default      BOOLEAN NOT NULL DEFAULT FALSE,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
```

No major schema additions — this phase reads heavily and writes saved layouts and not much else.

### 14.2 Endpoint catalogue

```
GET /api/v1/dashboard/team?from=&to=&projectId=
GET /api/v1/dashboard/team/today-pulse                # composed AI summary card
GET /api/v1/dashboard/individual/:membershipId?from=&to=
GET /api/v1/dashboard/individual/:membershipId/score-trend?days=
GET /api/v1/dashboard/project/:projectId?from=&to=
GET /api/v1/dashboard/compare/developers?ids=...&from=&to=
GET /api/v1/dashboard/compare/projects?ids=...&from=&to=
GET /api/v1/dashboard/leaderboard?from=&to=

GET /api/v1/layouts
POST /api/v1/layouts
PATCH /api/v1/layouts/:id
DELETE /api/v1/layouts/:id
POST /api/v1/layouts/:id/default
```

### 14.3 Consent projection pattern

Every individual-data endpoint follows this pattern:

1. `RbacGuard('manager','admin')` — establishes who is asking.
2. `ConsentGuard.assertCanView(viewer, subject, scope)` per subject.
3. Repository returns the aggregate row regardless; the projection layer **either** keeps named fields and includes sub-score breakdowns (full) **or** anonymises the row (aggregate_only).
4. Response envelope includes a `consent_status` field so the frontend renders the right state.

`/dashboard/leaderboard` only returns developers with `individual_consent`; the response includes a count of "developers not on leaderboard due to consent" without naming them.

### 14.4 Caching

- Redis key: `dashboard:{workspace_id}:{view}:{params_hash}:{consent_fingerprint}`.
- `consent_fingerprint` = sha256 of sorted `(membership_id, consent_state)` pairs in the workspace. Any consent change recomputes the fingerprint, invalidating cached individual rows automatically.
- TTL: 60 seconds for team views; 30 seconds for individual views during business hours, longer overnight.
- Cache headers (`Cache-Control: private, max-age=30`) added for the frontend's HTTP cache.

### 14.5 Comparative views

Per PRD 7.5, comparison endpoints accept 2–5 developers or 2–3 projects. Normalize to working days using the workspace's `working_days` and holiday calendar before returning charts.

### 14.6 SQL files

`sql/dashboard/`:
- `select_team_kpis_range.sql`
- `select_team_intent_distribution.sql`
- `select_individual_kpis_range.sql`
- `select_individual_active_hours_heatmap.sql`
- `select_individual_score_trend.sql`
- `select_project_kpis_range.sql`
- `select_project_open_pr_aging.sql`
- `select_leaderboard.sql`
- `select_today_pulse_components.sql`

### 14.7 Tests

- Consent matrix per endpoint, repeated for the 5 consent states × 3 roles. Release-blocking.
- Leaderboard never includes a non-consented developer.
- Cache invalidation: consent change for one developer flushes only individual-keyed entries, not team aggregates.
- Performance: `/dashboard/team` for a 20-developer workspace over 30 days returns < 300 ms p95 on indexed data.

### 14.8 Exit criteria

- Manager logs in, hits `/dashboard/team`, sees team KPIs + "Today's Pulse".
- Clicking an unconsented developer returns a locked-drilldown response (HTTP 200 with `consent_status: 'aggregate_only'`), not an error.
- A consented developer's drilldown shows full sub-score breakdown.

### 14.9 Risks

- **Over-fetching.** Tempting to return everything in one big payload. Split per-widget endpoints so the frontend can lazy-load and parallelize.

---

## 15. Phase 9 — Anomaly Detection

**Goal:** Implement all anomaly checks in PRD Module 8, routed through the notification system with the correct severity rules (critical = immediate, warning = daily digest, info = log only).

**Maps to PRD modules:** 8 (all sub-sections).

**Depends on:** Phases 5 (metrics, for thresholds), 11 (notifications) — Phase 11 can be a stub and filled in later if needed.

**Effort:** ~2 EW.

**Parallelizable with:** Phase 10, 12, 13, 14.

### 15.1 Database

```sql
-- 0009_anomalies.up.sql
CREATE TABLE anomalies (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id  UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  type          TEXT NOT NULL,                          -- 'inactivity','force_push','large_diff', etc.
  severity      TEXT NOT NULL CHECK (severity IN ('info','warning','critical')),
  subject_type  TEXT NOT NULL,
  subject_id    UUID NOT NULL,
  detail        JSONB NOT NULL,
  acknowledged  BOOLEAN NOT NULL DEFAULT FALSE,
  detected_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX anomalies_workspace_detected_idx
  ON anomalies (workspace_id, detected_at DESC);

CREATE TABLE anomaly_rules (
  workspace_id      UUID PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
  inactivity_days   SMALLINT NOT NULL DEFAULT 2,
  pr_stale_hours    SMALLINT NOT NULL DEFAULT 72,
  large_diff_multiplier REAL NOT NULL DEFAULT 10.0,
  immediate_alert_types TEXT[] NOT NULL DEFAULT '{force_push,pr_merged_no_review}',
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);
```

### 15.2 Detection workers (queue `metrics` or new `anomaly`)

- **`anomaly.inactivity`** — daily per developer. Skip if on leave, holiday, or had any PR/review/comment activity. Threshold from `anomaly_rules`. Apply consent guard before naming in any downstream notification.
- **`anomaly.force_push`** — triggered at ingestion (Phase 4 already emits the flag); writes `anomalies` row with `critical` severity, fans out to immediate notification.
- **`anomaly.large_diff`** — per commit; compares to developer's 30-day rolling average.
- **`anomaly.pr_stale`** — hourly job scanning open PRs > threshold with no review activity.
- **`anomaly.pr_merged_no_review`** — triggered on merge events.
- **`anomaly.project_inactivity`** — 3+ consecutive working days zero commits on an active project.
- **`anomaly.concentration`** — single developer > 80% of commits in 7-day window.

### 15.3 Routing rules

Per PRD 8.5:

| Severity | Routing |
|---|---|
| `critical` | Immediate email to admin + manager; in-app notification |
| `warning` | Queued for daily report's risk-flags section |
| `info` | Anomaly log only |

`anomaly_rules.immediate_alert_types` is workspace-configurable so admins can change which non-critical types trigger immediate alerts.

### 15.4 SQL files

`sql/anomalies/`:
- `insert_anomaly.sql`, `list_anomalies.sql`, `acknowledge_anomaly.sql`, `select_for_daily_digest.sql`
- `update_anomaly_rules.sql`, `find_anomaly_rules.sql`

### 15.5 API endpoints

```
GET   /api/v1/anomalies?from=&to=&severity=&type=
POST  /api/v1/anomalies/:id/acknowledge
GET   /api/v1/workspaces/:id/anomaly-rules
PATCH /api/v1/workspaces/:id/anomaly-rules
```

### 15.6 Tests

- Force-push on protected branch → critical anomaly + immediate notification recorded.
- Developer with 2 days zero commits but a PR review → no inactivity flag (PRD suppression rule).
- Non-consented developer's inactivity flag is recorded but routed as anonymous ("a team member") in any digest.
- Holiday day → no inactivity flags generated.

### 15.7 Exit criteria

- Anomalies appear in the daily report's risk-flags section.
- Critical anomalies trigger immediate emails to admin + manager.
- Manager can acknowledge an anomaly; acknowledged entries are filterable.

### 15.8 Risks

- **Alert fatigue.** Tune thresholds carefully; the PRD's design philosophy is non-punitive. Default rule values must avoid noisy false positives.

---

## 16. Phase 10 — Developer Personal Features

**Goal:** Developer Personal View (PRD Module 9) backend: personal dashboard, Transparency Mode, goals, kudos, skill profile, "My Week in Code" — all private to the developer except where they explicitly share.

**Maps to PRD modules:** 9 (all sub-sections).

**Depends on:** Phases 5, 6 (skill profile and narrative use AI).

**Effort:** ~3 EW.

**Parallelizable with:** Phases 12, 13, 14.

### 16.1 Database

```sql
-- 0010_personal.up.sql
CREATE TABLE personal_goals (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  membership_id UUID NOT NULL REFERENCES memberships(id) ON DELETE CASCADE,
  kind          TEXT NOT NULL,                          -- 'commit_frequency','reviews','custom'
  target        JSONB NOT NULL,                         -- e.g. { perWeek: 10 }
  period_start  DATE NOT NULL,
  period_end    DATE NOT NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE kudos (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id        UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  from_membership_id  UUID NOT NULL REFERENCES memberships(id),
  to_membership_id    UUID NOT NULL REFERENCES memberships(id),
  target_kind         TEXT NOT NULL CHECK (target_kind IN ('pr','commit')),
  target_ref          TEXT NOT NULL,                    -- external ref
  message             TEXT,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX kudos_to_idx ON kudos (to_membership_id);
CREATE INDEX kudos_from_idx ON kudos (from_membership_id);

CREATE TABLE skill_profiles (
  membership_id   UUID PRIMARY KEY REFERENCES memberships(id) ON DELETE CASCADE,
  dimensions      JSONB NOT NULL,                       -- { dim1: 0.8, dim2: 0.4, ... }
  history         JSONB NOT NULL DEFAULT '[]',          -- list of {date, dimensions}
  shared_with_manager BOOLEAN NOT NULL DEFAULT FALSE,
  computed_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE flag_notes (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  membership_id UUID NOT NULL REFERENCES memberships(id) ON DELETE CASCADE,
  anomaly_id    UUID REFERENCES anomalies(id) ON DELETE CASCADE,
  insight_id    UUID REFERENCES insights(id) ON DELETE CASCADE,
  body          TEXT NOT NULL,
  shared_with_manager BOOLEAN NOT NULL DEFAULT FALSE,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
```

### 16.2 API endpoints

```
GET    /api/v1/me/dashboard                            # developer self
GET    /api/v1/me/week-in-code                         # latest weekly narrative
GET    /api/v1/me/transparency                         # full score breakdown + source data
POST   /api/v1/me/transparency/notes                   # add a flag note
PATCH  /api/v1/me/transparency/notes/:id/share         # share with manager

GET    /api/v1/me/goals
POST   /api/v1/me/goals
PATCH  /api/v1/me/goals/:id
DELETE /api/v1/me/goals/:id

GET    /api/v1/me/skill-profile
PATCH  /api/v1/me/skill-profile/share                  # toggle shared_with_manager

POST   /api/v1/kudos
GET    /api/v1/me/kudos                                # received + given
GET    /api/v1/team/kudos                              # workspace-visible aggregate
```

### 16.3 Worker handlers

- **`personal.skill_profile.recompute`** — weekly per developer. Uses commit intent distribution, file path patterns, PR review patterns. Calls the AI provider's `assessSkillDimensions` (added to the LLM interface in Phase 6 or here). Stores radar data + history.
- **`personal.goal_progress`** — daily. Updates goal progress from `dev_daily_aggregates`. Sends optional mid-week encouragement if AI-enabled and developer opted in.

### 16.4 Privacy specifics

- `/me/*` endpoints accept only the requester's own `membership_id`. Other developers' personal data is **never** exposed regardless of role.
- Skill profile is private by default. Sharing flips `shared_with_manager`; only then does Phase 8's dashboard reveal it to a manager — and even then only summary metrics, not raw history.
- Kudos are workspace-visible by design (PRD 9.5).
- "My Week in Code" is always sent to the developer; manager view depends on consent (Phase 7 already enforces this).

### 16.5 Tests

- Developer A cannot fetch `/me/dashboard?membershipId=DeveloperB`.
- Manager cannot fetch a developer's skill profile if `shared_with_manager = false`.
- A goal set by a developer accrues progress accurately based on subsequent commits.
- Kudos given by a removed (status `removed`) developer remain visible.

### 16.6 Exit criteria

- Developer logs into mobile app, sees personal dashboard, weekly narrative, transparency breakdown, can set a goal and give kudos.
- Skill profile shows 5 dimensions (PRD open item: define the dimensions) on a radar chart.

### 16.7 Risks

- **PRD open item:** the 5 skill dimensions are unspecified. Decide before this phase. Suggested defaults to seed: Frontend, Backend, Testing, Refactoring, Documentation.


---

## 17. Phase 11 — Notifications System

**Goal:** Full implementation of PRD Module 10 — typed notifications, channels (email/in-app/push), per-user preferences, quiet hours, batched vs immediate frequency, and a 90-day retention history.

**Maps to PRD modules:** 10 (all sub-sections).

**Depends on:** Phase 1 (for users + audit), Phase 2 (workspace context). Other phases produce notification events that this system consumes.

**Effort:** ~2 EW.

**Parallelizable with:** Phase 9, 10, 12.

### 17.1 Database

```sql
-- 0011_notifications.up.sql
CREATE TABLE notifications (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id       UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  workspace_id  UUID REFERENCES workspaces(id) ON DELETE CASCADE,
  type          TEXT NOT NULL,
  payload       JSONB NOT NULL,
  read          BOOLEAN NOT NULL DEFAULT FALSE,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX notifications_user_created_idx
  ON notifications (user_id, created_at DESC);

CREATE TABLE notification_preferences (
  user_id       UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  type          TEXT NOT NULL,
  email         BOOLEAN NOT NULL DEFAULT TRUE,
  in_app        BOOLEAN NOT NULL DEFAULT TRUE,
  push          BOOLEAN NOT NULL DEFAULT FALSE,
  frequency     TEXT NOT NULL DEFAULT 'immediate' CHECK (frequency IN ('immediate','batched')),
  quiet_hours_start TIME,
  quiet_hours_end   TIME,
  PRIMARY KEY (user_id, type)
);

CREATE TABLE push_tokens (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id       UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  platform      TEXT NOT NULL CHECK (platform IN ('fcm_android','apns_ios','fcm_ios')),
  token         TEXT NOT NULL,
  device_label  TEXT,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_used_at  TIMESTAMPTZ
);

CREATE TABLE batched_outbox (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id       UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  type          TEXT NOT NULL,
  payload       JSONB NOT NULL,
  enqueued_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  flushed_at    TIMESTAMPTZ
);
```

### 17.2 Notification types (from PRD)

| Type | Default channel | Default urgency |
|---|---|---|
| `daily_report_ready` | email + in_app | normal |
| `weekly_digest_ready` | email + in_app | normal |
| `critical_anomaly` | email (immediate) | critical |
| `warning_anomaly` | daily digest | warning |
| `pr_stale` | email + in_app | warning |
| `ai_insight` | in_app | normal |
| `repo_sync_failure` | email (admin) | warning |
| `leave_acknowledged` | in_app (admin) | normal |

### 17.3 Worker (`notifications` queue)

- **`notifications.enqueue`** — any module emits a `NotificationRequest`; this handler:
  1. Resolves recipients (user list).
  2. For each recipient: load `notification_preferences` (default if absent).
  3. Apply quiet-hours rule: defer to end of quiet hours unless `critical`.
  4. Apply frequency rule: `immediate` → fan out now; `batched` → write to `batched_outbox`.
  5. Critical types bypass batching and quiet hours.
- **`notifications.deliver.email`** — calls transactional email API.
- **`notifications.deliver.push`** — FCM call for mobile devices.
- **`notifications.batch.flush`** — scheduled (e.g. at end of quiet hours and daily digest time): pulls from `batched_outbox` and composes one summary notification per user.
- **`notifications.retention`** — daily: delete notifications older than 90 days.

### 17.4 SQL files

`sql/notifications/`:
- `insert_notification.sql`, `mark_read.sql`, `mark_all_read.sql`, `list_notifications.sql`
- `upsert_preference.sql`, `select_preferences_for_user.sql`
- `insert_push_token.sql`, `delete_push_token.sql`, `list_push_tokens.sql`
- `insert_batched.sql`, `select_batched_for_user.sql`, `mark_batched_flushed.sql`
- `delete_notifications_older_than.sql`

### 17.5 API endpoints

```
GET    /api/v1/notifications?read=&type=
PATCH  /api/v1/notifications/:id/read
POST   /api/v1/notifications/read-all
GET    /api/v1/notifications/preferences
PATCH  /api/v1/notifications/preferences
POST   /api/v1/me/push-tokens                       # mobile registers
DELETE /api/v1/push-tokens/:id
```

### 17.6 Tests

- Quiet hours: a non-critical notification during quiet hours is deferred; a critical one is delivered immediately.
- Batched preference produces a single end-of-day summary, not one per event.
- Preference change takes effect on the next notification (no caching pitfalls).
- 91-day-old notification is purged.

### 17.7 Exit criteria

- All notification types from PRD 10.1 produce records and deliver per preferences.
- Mobile push works against FCM in staging.

### 17.8 Risks

- **Email deliverability.** SPF/DKIM/DMARC set up early; warm up the sending domain before beta.

---

## 18. Phase 12 — Settings & Admin APIs

**Goal:** Surface all admin controls per PRD Module 11 — workspace settings, member management, consent visibility, repo/project management, integration management, AI settings, report settings, and the audit log viewer.

**Maps to PRD modules:** 11 (all sub-sections).

**Depends on:** Phases 2, 3, 6.

**Effort:** ~2 EW. Mostly thin CRUD on top of existing tables.

**Parallelizable with:** Phase 9, 10, 11, 13.

### 18.1 Endpoints (most reuse Phase 2/3/6 tables)

Workspace settings already have endpoints from Phase 2. This phase adds:

```
GET    /api/v1/workspaces/:id/ai-settings
PATCH  /api/v1/workspaces/:id/ai-settings              # toggle AI, frequency, sensitivity
GET    /api/v1/workspaces/:id/score-weights
PATCH  /api/v1/workspaces/:id/score-weights           # admin-configurable weights (PRD 3.6)
GET    /api/v1/workspaces/:id/report-settings
PATCH  /api/v1/workspaces/:id/report-settings
POST   /api/v1/workspaces/:id/exports/scheduled
PATCH  /api/v1/exports/scheduled/:id
DELETE /api/v1/exports/scheduled/:id

POST   /api/v1/workspaces/:id/transfer-admin           # transfer admin role
POST   /api/v1/workspaces/:id/anonymise                # toggle pseudonymised display
```

The Audit log endpoint from Phase 1 remains; this phase adds CSV export of the log.

### 18.2 Database

```sql
-- 0012_settings.up.sql
CREATE TABLE workspace_ai_settings (
  workspace_id    UUID PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
  enabled         BOOLEAN NOT NULL DEFAULT TRUE,
  insight_frequency TEXT NOT NULL DEFAULT 'daily' CHECK (insight_frequency IN ('daily','weekly','both')),
  sensitivity     TEXT NOT NULL DEFAULT 'standard' CHECK (sensitivity IN ('conservative','standard')),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE scheduled_exports (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id  UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  recipient_email TEXT NOT NULL,
  frequency     TEXT NOT NULL CHECK (frequency IN ('weekly','monthly')),
  scope         JSONB NOT NULL,                          -- {includes: [...]}
  active        BOOLEAN NOT NULL DEFAULT TRUE,
  next_run_at   TIMESTAMPTZ NOT NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE workspace_flags (
  workspace_id    UUID PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
  pseudonymise_names BOOLEAN NOT NULL DEFAULT FALSE,
  leaderboard_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  developer_card_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
```

### 18.3 Tests

- Score-weight changes immediately affect subsequent score computations; existing scores remain pinned to the snapshot they used.
- Pseudonymisation flips display names everywhere (verified by sampling dashboard, report, and notification outputs).
- Scheduled export creates a recurring job; cancelling it stops future runs.
- Admin role transfer cannot leave the workspace with zero admins.

### 18.4 Exit criteria

- All PRD Module 11 sections are functional via the API.
- Audit log shows entries for every settings change.

---

## 19. Phase 13 — Billing & Subscription

**Goal:** Stripe-backed billing with three plans, 14-day Growth trial, plan enforcement (seats/repos/features), payment retries with grace period, and invoice handling. Per PRD Module 12.

**Maps to PRD modules:** 12 (all sub-sections).

**Depends on:** Phase 1 (user identity) and Phase 2 (workspace).

**Effort:** ~3 EW. Stripe integration is mechanical; the **plan enforcement layer** is the work.

**Parallelizable with:** Phases 9, 10, 11, 12.

### 19.1 Database

```sql
-- 0013_billing.up.sql
CREATE TABLE subscriptions (
  workspace_id          UUID PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
  plan                  TEXT NOT NULL CHECK (plan IN ('free','starter','growth')),
  status                TEXT NOT NULL CHECK (status IN ('trialing','active','past_due','canceled','grace')),
  stripe_customer_id    TEXT,
  stripe_subscription_id TEXT,
  billing_interval      TEXT CHECK (billing_interval IN ('monthly','annual')),
  trial_ends_at         TIMESTAMPTZ,
  current_period_start  TIMESTAMPTZ,
  current_period_end    TIMESTAMPTZ,
  grace_until           TIMESTAMPTZ,
  updated_at            TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE invoices (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id    UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  stripe_invoice_id TEXT NOT NULL UNIQUE,
  amount_cents    INT NOT NULL,
  currency        TEXT NOT NULL,
  status          TEXT NOT NULL,
  pdf_url         TEXT,
  issued_at       TIMESTAMPTZ NOT NULL,
  paid_at         TIMESTAMPTZ
);

CREATE TABLE payment_attempts (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id    UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  stripe_event_id TEXT NOT NULL UNIQUE,
  attempt_number  SMALLINT NOT NULL,
  outcome         TEXT NOT NULL,
  attempted_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
```

### 19.2 Plan capability map

A pure-data structure (not in DB) drives feature gating:

```ts
const plans = {
  free:    { developers: 3,  repositories: 1,  dailyReports: false, ai: 'none',     forecasting: false, anomaly: 'none',  personalView: false, nlQuery: false, exports: 'none' },
  starter: { developers: 10, repositories: Infinity, dailyReports: true,  ai: 'team_only', forecasting: false, anomaly: 'basic', personalView: false, nlQuery: false, exports: 'none' },
  growth:  { developers: 20, repositories: Infinity, dailyReports: true,  ai: 'full',      forecasting: true,  anomaly: 'full',  personalView: true,  nlQuery: true,  exports: 'pdf_csv_scheduled' },
};
```

A `PlanGuard` middleware checks the active workspace's plan against required capability; on miss it returns `FEATURE_NOT_IN_PLAN` with an `upgrade_to` field. Seat/repo limits checked at the invite/repo-select boundary with `PLAN_LIMIT_DEVELOPERS` / `PLAN_LIMIT_REPOS`.

### 19.3 Workers (`billing` queue)

- **`billing.stripe_webhook`** — entrypoint for Stripe events. Idempotent on `stripe_event_id`. Handles `invoice.paid`, `invoice.payment_failed`, `customer.subscription.updated`, `customer.subscription.deleted`.
- **`billing.trial_reminders`** — repeatable: day-7 reminder, day-12 (2-day) warning.
- **`billing.payment_retry`** — on failure, schedules retry attempts 2 and 3 over 7 days.
- **`billing.downgrade_on_failure`** — after retries exhausted: set plan to `free`, status `grace`, send notifications, hide gated features (data retained).
- **`billing.scheduled_export`** — runs scheduled exports created in Phase 12.

### 19.4 API endpoints

```
GET    /api/v1/workspaces/:id/subscription
POST   /api/v1/workspaces/:id/subscription/start-trial
POST   /api/v1/workspaces/:id/subscription/upgrade   # returns Stripe Checkout URL
POST   /api/v1/workspaces/:id/subscription/portal    # Stripe customer portal URL
POST   /api/v1/workspaces/:id/subscription/cancel
GET    /api/v1/workspaces/:id/invoices

POST   /api/v1/stripe/webhook                        # public, signature-verified
```

### 19.5 Tests

- Trial state shows correct `trial_ends_at`; day-7 and day-12 reminders queued.
- Webhook replay (same `stripe_event_id`) is idempotent.
- Payment failure → 3 retries over 7 days → downgrade to free with `grace` status and notification.
- Annual plan = 10 months price (verified by Stripe price configuration test).
- Plan-gated endpoint returns `FEATURE_NOT_IN_PLAN` for non-Growth workspace hitting NL query.

### 19.6 Exit criteria

- A new workspace can start a Growth trial, upgrade via Stripe Checkout, manage cards via Portal, see invoices.
- Plan enforcement messages are graceful (no crashes).

### 19.7 Risks

- **Stripe webhook reliability.** Must verify signatures + handle out-of-order events. Track Stripe event timestamps not just IDs.
- **Currency.** v1 defaults to USD; add currency code in `invoices` to avoid retrofit.


---

## 20. Phase 14 — Reporting & Export

**Goal:** Report history browsing, PDF and CSV exports, scheduled CSV exports (recurring), and shareable read-only dashboard snapshots with consent enforcement and 30-day expiry. Per PRD Module 13.

**Maps to PRD modules:** 13 (all sub-sections).

**Depends on:** Phases 7 (reports), 8 (dashboards), 13 (plan gating).

**Effort:** ~2 EW.

**Parallelizable with:** Phase 15, 16.

### 20.1 Database

```sql
-- 0014_exports.up.sql
CREATE TABLE export_jobs (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id  UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  requested_by  UUID NOT NULL REFERENCES users(id),
  kind          TEXT NOT NULL CHECK (kind IN ('report_pdf','metrics_csv','developer_csv','project_csv','anomaly_csv','workspace_full')),
  scope         JSONB NOT NULL,                          -- date range, filters
  status        TEXT NOT NULL CHECK (status IN ('pending','running','ready','failed','expired')),
  artifact_url  TEXT,
  expires_at    TIMESTAMPTZ,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  completed_at  TIMESTAMPTZ
);

CREATE TABLE shareable_snapshots (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id  UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  created_by    UUID NOT NULL REFERENCES users(id),
  view_kind     TEXT NOT NULL,                            -- 'team','project','individual'
  scope         JSONB NOT NULL,
  rendered_payload JSONB NOT NULL,                        -- frozen snapshot data
  token_hash    TEXT NOT NULL,
  expires_at    TIMESTAMPTZ NOT NULL,                     -- 30 days default
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
```

### 20.2 Worker handlers (queue `reports` or new `exports`)

- **`export.report_pdf`** — fetches a prior report and re-renders if PDF missing.
- **`export.csv`** — streams rows from aggregate tables to a CSV in object storage. Applies consent guard per row.
- **`export.scheduled`** — triggered by Phase 12's scheduled jobs; composes CSV and emails it.
- **`export.workspace_full`** — GDPR export package; runs in Phase 15 path with longer SLA.
- **`export.cleanup`** — daily: purges expired snapshots and old export artifacts.

### 20.3 API endpoints

```
GET    /api/v1/reports/:id/export.pdf
POST   /api/v1/exports                                # body { kind, scope }
GET    /api/v1/exports/:id                            # status + signed URL when ready
GET    /api/v1/exports

POST   /api/v1/snapshots                              # create
GET    /api/v1/snapshots/:token                       # public read (token-based)
DELETE /api/v1/snapshots/:id
```

### 20.4 Snapshot consent enforcement

When generating a snapshot:

1. Materialize the dashboard payload **applying current consent decisions for every developer**.
2. Persist the materialized payload as JSONB — it does **not** update later (PRD: "time-stamped and does not update").
3. If a developer later revokes consent, existing snapshots remain frozen (per PRD); but new snapshots reflect the new state. This is the intended behaviour but should be called out clearly in admin UI so admins understand the implication.

### 20.5 Plan gating

- PDF export → Growth only.
- Scheduled CSV → Growth only.
- Snapshot links → Growth only (PRD does not specify; assume Growth; flag for product decision).

### 20.6 Tests

- A snapshot created today, then a consent revocation tomorrow → snapshot still renders the same (intended).
- Snapshot link works without authentication; expires after 30 days returning `410 GONE`.
- CSV export of a non-consented developer's individual rows returns aggregated rows only.

### 20.7 Exit criteria

- Manager exports a CSV of last month's metrics; received via signed URL.
- Manager generates a snapshot link; recipient opens in incognito and sees the view.
- Scheduled monthly export delivers reliably.

---

## 21. Phase 15 — Security Hardening & GDPR

**Goal:** Finalize 2FA, session management, GDPR data export/deletion, pseudonymisation, and conduct a security review. Per PRD Module 14.3–14.6.

**Maps to PRD modules:** 14.3 (2FA), 14.4 (sessions), 14.5 (data security), 14.6 (privacy/compliance).

**Depends on:** Phase 1 (auth scaffolding), Phase 14 (export pipeline).

**Effort:** ~2 EW.

**Parallelizable with:** Phase 16.

### 21.1 Database

```sql
-- 0015_security.up.sql
CREATE TABLE totp_recovery_codes (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id       UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  code_hash     TEXT NOT NULL,
  used_at       TIMESTAMPTZ
);

CREATE TABLE gdpr_requests (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id       UUID NOT NULL REFERENCES users(id),
  workspace_id  UUID REFERENCES workspaces(id),
  kind          TEXT NOT NULL CHECK (kind IN ('export','delete')),
  status        TEXT NOT NULL CHECK (status IN ('received','running','complete','failed')),
  artifact_url  TEXT,
  requested_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  completed_at  TIMESTAMPTZ
);
```

### 21.2 2FA

- TOTP secret generated server-side, encrypted with KMS-derived key before storing.
- 10 recovery codes generated at setup, hashed (Argon2id), shown once.
- Recovery code use marks `used_at` and triggers regeneration of all codes + email notification.
- Admin enforcement: a workspace flag forces 2FA for managers/admins; grace period of 7 days with daily reminders.

### 21.3 Sessions

Already in Phase 1; this phase adds the UI-backing endpoints and ensures revoke-all-other-sessions correctly excludes the current session.

### 21.4 GDPR

- **Export (Art. 20):** worker compiles all attributable data for the user across the workspace (memberships, consent log, commits attributed, insights about them, kudos, goals, notifications). Output is a ZIP of JSON files in object storage; signed URL emailed.
- **Deletion (Art. 17):** purges attributable rows in a transaction:
  - User row anonymized (`email = null`, `full_name = 'Deleted User'`).
  - Commits and PRs keep aggregates but `author_membership_id` set to NULL.
  - Audit trail preserved (regulatory necessity) with anonymized actor.
  - 30-day SLA: queue with explicit deadline tracking + alerting.

### 21.5 Pseudonymisation

`workspace_flags.pseudonymise_names = true` toggles a display-time transform: any name leaving the API (dashboard payloads, reports, notifications) is replaced with a stable pseudonym (e.g. "Developer 7"). The transform is a single utility called at the response-projection boundary.

### 21.6 Tests

- 2FA enforced by admin: a manager logging in without 2FA configured is redirected to setup.
- Recovery code reuse rejected.
- GDPR deletion: after request, the user can no longer log in; their commits remain in aggregates but their name is gone from everywhere.
- Pseudonymisation flag flips names across all output paths (dashboard, reports, notifications, exports).

### 21.7 Exit criteria

- All PRD Module 14 features pass acceptance tests.
- An external security review (or internal threat model walkthrough at minimum) is complete with no open critical issues.

---

## 22. Phase 16 — Team Health & Collaboration

**Goal:** Implement PRD Module 15 — Team Pulse dashboard, collaboration graph, bottleneck detection, workload balance insights, kudos aggregation.

**Maps to PRD modules:** 15 (all sub-sections).

**Depends on:** Phases 5, 6, 8, 10.

**Effort:** ~2 EW.

**Parallelizable with:** Phase 14, 15.

### 22.1 Database

```sql
-- 0016_teamhealth.up.sql
CREATE TABLE team_pulse_snapshots (
  workspace_id    UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  period_start    DATE NOT NULL,
  energy_score    REAL NOT NULL,
  cycle_time_p50  INT,
  cycle_time_p90  INT,
  throughput_commits INT,
  throughput_merges INT,
  wip_open_prs    INT,
  computed_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, period_start)
);

CREATE TABLE collaboration_edges (
  workspace_id    UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  period_start    DATE NOT NULL,
  reviewer_membership_id UUID NOT NULL REFERENCES memberships(id),
  author_membership_id   UUID NOT NULL REFERENCES memberships(id),
  review_count    INT NOT NULL DEFAULT 0,
  PRIMARY KEY (workspace_id, period_start, reviewer_membership_id, author_membership_id)
);
```

### 22.2 Workers

- **`teamhealth.pulse.compute`** — weekly: aggregates cycle time, throughput, WIP, energy score.
- **`teamhealth.collab.compute`** — weekly: builds reviewer→author edge counts.
- **`teamhealth.bottleneck.scan`** — daily: detects stuck PRs, single-reviewer bottlenecks, single-contributor-on-critical-project flags. Emits anomalies.
- **`teamhealth.workload.assess`** — weekly: AI-assisted call producing team-framed observations (never individual judgment).

### 22.3 API endpoints

```
GET /api/v1/teamhealth/pulse?from=&to=
GET /api/v1/teamhealth/collaboration-graph?from=&to=
GET /api/v1/teamhealth/bottlenecks
GET /api/v1/teamhealth/workload-insights
```

### 22.4 Consent in the collaboration graph

Per PRD 15.2, the graph defaults to pseudonyms; names appear only for developers with `individual_consent`. Mixed graphs (some named, some pseudonymised) are supported. If no developer is consented, the graph is fully anonymised.

### 22.5 Tests

- Pulse score moves correctly across a synthetic week of declining velocity.
- Bottleneck detection identifies a single reviewer who reviewed 100% of PRs.
- Collaboration graph in a mixed-consent workspace shows correct mix of names and pseudonyms.

### 22.6 Exit criteria

- Team Pulse dashboard widgets render with real data.
- Workload balance produces team-framed suggestions, never individual blame.

---

## 23. Phase 17 — Performance, Load Testing, Launch Prep

**Goal:** Confirm the system meets non-functional requirements, complete launch checklists (legal, billing, monitoring, runbooks), and harden against the worst-case ingestion + dashboard load.

**Maps to PRD modules:** Non-functional (TRD §20).

**Depends on:** All prior phases.

**Effort:** ~3 EW.

### 23.1 Load testing

- **Webhook receiver:** synthetic burst of 1000 events/min sustained for 30 min. Target: p95 < 300 ms, zero data loss, queue depth recovers within 5 minutes after the burst.
- **Dashboard reads:** 50 concurrent managers fetching team views. Target: p95 < 500 ms cold, < 100 ms warm (cache hit).
- **Report generation:** 100 workspaces all triggering at 09:00 in different timezones. Target: all reports delivered within 10 minutes.
- **Backfill:** seed a 90-day, 5000-commit repo and measure full backfill time + rate-limit interaction.

### 23.2 Disaster recovery

- DB backups: continuous WAL archiving + daily snapshots, retention 30 days.
- Verified restore drill on staging from yesterday's backup.
- Object-storage versioning enabled.
- Dead-letter queue size alarms; runbook for replay.

### 23.3 Runbooks (written by end of this phase)

- Deploy / rollback.
- Restore from backup.
- Replay DLQ jobs.
- Rotate secrets (OAuth client secret, LLM provider key, Stripe webhook secret).
- Add a new LLM provider adapter.
- Drop expired raw-event partition.
- Reset a stuck workspace integration.
- Handle a Stripe webhook outage.

### 23.4 Compliance & docs

- Privacy policy live (covers consent, retention, GDPR rights).
- DPA template available.
- Status page (public).
- API documentation published (internal for v1; public Phase 2).

### 23.5 Beta gating

A short closed beta with 3–5 real teams before GA:

- Daily standup on errors/feedback.
- Feature flag toggles ready for any feature that misbehaves.
- Rollback plan rehearsed.

### 23.6 Exit criteria (= launch criteria)

See §26.

### 23.7 Risks

- **AI cost surprises in real-world data.** Beta is the chance to calibrate caps and caching.
- **Edge-case webhook payloads.** Real repos do unusual things (force-push to default branch with merge commits, etc.); the beta will surface what fixtures missed.

---

## 24. Risk Register

| # | Risk | Probability | Impact | Mitigation | Owner |
|---|---|---|---|---|---|
| R1 | Consent guard bypassed by a new feature | Medium | Severe | Repository contract requires consent decision parameter; release-blocking test matrix; PR template checklist | Backend lead |
| R2 | Source code accidentally stored | Low | Severe | Ingestion-layer strip + assertion test on persisted payloads | Data engineer |
| R3 | GitHub/GitLab rate limits hit during backfill | Medium | Moderate | Per-integration token bucket; backoff; admin-visible progress | Data engineer |
| R4 | LLM provider outage | Medium | Moderate | Provider abstraction allows swap; degraded paths skip AI without blocking reports | AI engineer |
| R5 | Webhook receiver downtime causes data loss | Low | Severe | Redundant deploys; polling fallback; failure backfill from platform API | Backend lead |
| R6 | Default Commit Context Score weights are wrong | Medium | Moderate | Beta tunes them; weights workspace-configurable from day one | Product + Data |
| R7 | Stripe webhook out-of-order | Medium | Moderate | Idempotency by event ID + Stripe timestamp; replay-safe handlers | Backend (product) |
| R8 | Timezone bugs in scheduling | High | Moderate | `luxon`/`date-fns-tz`; explicit DST tests; per-workspace cron resolution at trigger time | Backend |
| R9 | Email deliverability | Medium | Moderate | SPF/DKIM/DMARC; warmed sending domain; bounce tracking | DevOps |
| R10 | Plan-gating leak (feature available outside plan) | Medium | Moderate | `PlanGuard` decorator on every gated endpoint; test per plan | Backend (product) |
| R11 | Pgtyped pipeline fragility | Low | Low | Fallback to `kanel` row types + hand-written param types | Backend lead |
| R12 | PDF rendering OOM | Medium | Low | Dedicated worker pool; per-job timeout; queue rate limit | DevOps |
| R13 | Identity resolution attributes wrong author | Medium | Moderate | Unresolved bucket + admin merge tool; conservative auto-link only on exact match | Data engineer |
| R14 | GDPR deletion misses an attribution | Low | Severe | Inventory test asserts no `author_membership_id` references after deletion | Security |
| R15 | Dashboard cache serves stale individual data after consent revocation | Low | Severe | Consent fingerprint in cache key; cache invalidation tested | Backend lead |

---

## 25. Definition of Done (per feature)

A feature is **not** done until **every** item is true:

**Schema & data**
- [ ] Migration committed with both `.up.sql` and `.down.sql`
- [ ] Indexes added for any new query patterns
- [ ] Expand/contract pattern followed for any breaking change
- [ ] Retention/partition strategy in place if applicable

**Code**
- [ ] All SQL in `.sql` files; no template-string SQL
- [ ] `pgtyped` types regenerated; CI clean
- [ ] Repository → service → controller layering respected
- [ ] No cross-module DB access
- [ ] All new error codes added to the shared catalogue
- [ ] AppError subclasses used, never raw `Error`

**Consent & security**
- [ ] Any individual-data path passes through `ConsentGuard.assertCanView()`
- [ ] Consent decision matrix tests added for the new endpoint
- [ ] RBAC decorator applied if role-restricted
- [ ] Audit log written in the same transaction as the action
- [ ] No secret committed; secret refs only point to vault keys

**Tests**
- [ ] Unit tests for service logic
- [ ] Integration tests for repository + DB
- [ ] Happy path + error paths + consent paths covered
- [ ] Load-relevant features include a basic performance assertion

**Observability**
- [ ] Structured logs at info/warn/error with correlation ID
- [ ] Metrics emitted (count, latency, error rate) for new repos / services / workers
- [ ] Dashboards updated if a new SLO is introduced

**Documentation**
- [ ] OpenAPI spec updated; generated clients pass build
- [ ] ADR written for any non-trivial decision
- [ ] Runbook updated if operational behaviour changed

**Review**
- [ ] PR approved by at least one reviewer (two for migrations, consent guard, billing)
- [ ] Security review where the checklist requires it

---

## 26. Release Criteria

DevPulse v1 is releasable when **all** of the following hold:

**Functional**
- All 15 PRD modules implemented and tested.
- All 63 PRD flowcharts pass an end-to-end scenario test.
- Cross-module consent enforcement test matrix is 100% green.
- All 8 PRD Appendix A open items have decisions recorded and implemented.

**Non-functional**
- p95 latency targets met (dashboard < 500 ms cold / < 100 ms warm; webhook receiver < 300 ms; report generation completes within window).
- Load test passed at 5× expected concurrent workspaces.
- Backup + restore drill completed successfully.
- DLQ alerting + runbooks tested.

**Security**
- Threat model reviewed; no open critical or high findings.
- Secret scanning clean; dependency audit clean.
- 2FA functional and enforceable.
- GDPR export + deletion verified end-to-end.

**Operational**
- Staging + production environments stable for 14 consecutive days.
- Status page live.
- On-call rotation defined.
- Billing tested with live Stripe in test mode and verified in production with a real internal workspace.

**Beta sign-off**
- 3+ real teams used the product for 4+ weeks.
- Critical-bug count = 0; high-bug count ≤ a small agreed threshold.
- AI insight feedback rate (manager "accurate") ≥ a target threshold defined during beta.

When all of these are checked, the team can promote v1 to general availability.

---

*End of Backend Implementation Plan — DevPulse v1.0*
