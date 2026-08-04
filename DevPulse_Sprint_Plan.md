# DevPulse — Backend Sprint Plan

| Field | Value |
|---|---|
| **Document** | Backend Sprint Plan |
| **Version** | 1.0 |
| **Source** | Backend Implementation Plan v1.0 (17 phases, ~42 engineer-weeks sequential) |
| **Sprint length** | 2 weeks |
| **Team assumed** | 2 backend engineers (a senior lead + one engineer) |
| **Wall-clock target** | ~22 sprints / ~44 calendar weeks / ~10 months including buffer |
| **Methodology** | Two-week sprints, planning Monday week 1, demo + retro Friday week 2 |

---

## 1. How to Use This Plan

This converts the phased implementation plan into a concrete sprint-by-sprint roadmap. Each sprint:

- **Sprint goal** — one sentence the team can rally around
- **Maps to phases** — traceability to the Backend Implementation Plan
- **Stories** — units of work, each estimated in **story points** (Fibonacci: 1, 2, 3, 5, 8, 13)
- **Acceptance criteria** — what "done" means for the sprint
- **Demo** — what's shown at sprint review
- **Carry-over risk** — likely tasks that may slip
- **Dependencies / parallel work** — what unlocks or blocks

### 1.1 Capacity assumptions

- Each engineer: 8 working days per sprint (allowing for meetings, code review, on-call interrupts).
- Per-engineer capacity: **~20–24 story points/sprint** (1 SP ≈ a focused half-day of work).
- Team capacity at 2 engineers: **~40–48 SP/sprint**.
- The lead spends ~30% of time on review, design, and unblocking — counted in capacity, so their effective output is ~16–18 SP.
- **Sprint 1 is loaded lightly** because the team is bootstrapping the environment.

### 1.2 Sprint conventions

- **Monday week 1**: planning + kickoff (2 hours).
- **Daily standup**: 15 minutes async or sync.
- **Wednesday week 2**: mid-sprint check, scope adjustment if needed.
- **Friday week 2**: demo (30 min) + retrospective (30 min).
- **Carry-over policy**: an incomplete story carries to the next sprint at its original estimate; it does not get re-estimated to fit.

### 1.3 Definition of "Sprint Done"

A sprint exits successfully when:

1. All committed stories meet the Definition of Done (Backend Implementation Plan §25).
2. CI green on `main` for the sprint's merged work.
3. Demo runs end-to-end without rehearsal hacks.
4. Retro action items are recorded with owners.
5. The next sprint's backlog is groomed and estimated.

### 1.4 Estimation calibration

Story points are calibrated against these reference stories:

| SP | Reference story |
|---|---|
| 1 | Add a new field to an existing endpoint and its OpenAPI spec |
| 2 | Add a new `.sql` query + repository method + service call + test |
| 3 | Add a simple CRUD endpoint with 3 fields and authz check |
| 5 | Build a non-trivial worker handler (e.g. one anomaly detection rule) |
| 8 | Build a complete feature crossing controller → service → repo → SQL → tests (e.g. invitation acceptance flow) |
| 13 | Cross-cutting build (e.g. Consent Guard, AI provider interface). Should usually be split. |

### 1.5 Sprint numbering and naming

Sprints are numbered `S01..S22`. Each has a memorable name reflecting the goal — useful in retros and roadmap comms.

---

## 2. Roadmap At-a-Glance

```
Quarter 1 (Sprints 1–6)     Foundations & Core Ingestion
  S01  Bootstrap                       Phase 0
  S02  Auth & RBAC                     Phase 1
  S03  Consent Guard & Audit           Phase 1
  S04  Workspace & Onboarding I        Phase 2
  S05  Onboarding II + Git OAuth       Phase 2 + Phase 3
  S06  Webhooks & Ingestion Skeleton   Phase 3 + Phase 4 start

Quarter 2 (Sprints 7–12)    Data Spine & AI
  S07  Normalization & Classification  Phase 4
  S08  Backfill & Sync Health          Phase 4
  S09  Metrics Aggregates              Phase 5
  S10  Commit Context Score            Phase 5
  S11  AI Layer & Insights             Phase 6
  S12  AI Narratives & NL Query        Phase 6 + Phase 7 start

Quarter 3 (Sprints 13–18)   Delivery & Product Surfaces
  S13  Daily Reports                   Phase 7
  S14  Weekly Reports + Dashboards I   Phase 7 + Phase 8
  S15  Dashboards II + Anomalies I     Phase 8 + Phase 9
  S16  Anomalies II + Notifications    Phase 9 + Phase 11
  S17  Developer Personal View         Phase 10
  S18  Settings & Admin                Phase 12

Quarter 4 (Sprints 19–22)   Commercial & Launch
  S19  Billing I (Stripe + Plans)      Phase 13
  S20  Billing II + Exports            Phase 13 + Phase 14
  S21  Security Hardening + GDPR       Phase 15
  S22  Team Health + Launch Prep       Phase 16 + Phase 17
```

**Buffer sprints** — none built in by default. Two additional sprints (S23, S24) are reserved as **launch contingency** (described in §5).

---

## 3. Sprint-by-Sprint

### Sprint S01 — Bootstrap

**Sprint goal:** A freshly-cloned repo brings up api + worker + Postgres + Redis with `pnpm dev`, CI green on empty PR, observability skeleton emitting metrics.

**Maps to:** Phase 0 (Foundation & Tooling)

**Team capacity used:** ~30 SP (intentionally light; bootstrapping has setup overhead)

**Stories:**

| ID | Title | SP | Owner |
|---|---|---|---|
| S01-01 | Monorepo init (pnpm workspaces, TS strict, ESLint, Prettier, husky) | 3 | Lead |
| S01-02 | Custom ESLint rule forbidding template-string SQL | 2 | Lead |
| S01-03 | NestJS api skeleton + worker process skeleton | 3 | Lead |
| S01-04 | Postgres driver wrapper (`postgres.js` or `pg`) + connection pool + `withTransaction` helper | 3 | Engineer |
| S01-05 | `pgtyped` configured, scanning `**/sql/**/*.sql`, generating `.types.ts` | 3 | Engineer |
| S01-06 | Migration tool (`node-pg-migrate` or `dbmate`) + first migration creating `app_meta` table | 2 | Engineer |
| S01-07 | Redis + BullMQ baseline, empty queue definitions, worker host with no handlers | 3 | Engineer |
| S01-08 | Config module with Zod env schema; secrets vault adapter interface | 2 | Lead |
| S01-09 | Structured logging (`pino` JSON) with `x-correlation-id` middleware | 2 | Lead |
| S01-10 | OpenTelemetry SDK init + `/healthz`, `/readyz`, `/metrics` endpoints | 2 | Engineer |
| S01-11 | CI pipeline (typecheck, lint, unit, integration with Postgres + Redis services, build) | 3 | Lead |
| S01-12 | Container builds for api and worker | 2 | Lead |

**Acceptance criteria:**
- `pnpm install && pnpm dev` brings everything up on localhost.
- `pnpm migrate` applies cleanly; `pnpm migrate:down` reverses.
- `pnpm sql:typegen` regenerates types from a trivial seeded query.
- CI green on an empty PR.
- `/healthz`, `/readyz`, `/metrics` return 200.
- Logger emits JSON with correlation ID propagated.

**Demo:** Show a developer can clone the repo, run one command, and have everything running locally. Show the CI run for an empty PR. Show the Grafana scratchpad with the first `prom-client` metric.

**Carry-over risk:**
- `pgtyped` setup friction. Time-box to 2 days; fallback to `kanel`.
- CI Postgres flakiness in early runs.

**Dependencies / parallel:** None. Whole team is on this.

---

### Sprint S02 — Auth & RBAC

**Sprint goal:** Users can register, log in (password + Google SSO + magic link), and a working RBAC guard rejects unauthorized requests. The error envelope, AppError taxonomy, and audit log skeleton are in place.

**Maps to:** Phase 1 (Core Platform) — first half

**Team capacity used:** ~42 SP

**Stories:**

| ID | Title | SP | Owner |
|---|---|---|---|
| S02-01 | Migration 0001 — users, password_history, sessions, magic_links | 3 | Engineer |
| S02-02 | Migration — memberships table (FK to workspaces deferred) + audit_log | 2 | Engineer |
| S02-03 | `sql/auth/*.sql` — all auth queries with pgtyped types | 5 | Engineer |
| S02-04 | `AppError` base class + error taxonomy (initial codes) + global exception filter | 3 | Lead |
| S02-05 | Argon2id password hashing service + policy enforcement (last 5 hashes) | 3 | Engineer |
| S02-06 | Email + password register / login endpoints | 5 | Engineer |
| S02-07 | Magic link request + consume endpoints (15-min expiry) | 3 | Engineer |
| S02-08 | Google OAuth start + callback (PKCE) | 5 | Lead |
| S02-09 | Session management — create, list, revoke individual, revoke others | 3 | Engineer |
| S02-10 | `AuthGuard` middleware (cookie web + Bearer mobile) | 3 | Lead |
| S02-11 | `RbacGuard(...allowedRoles)` decorator + role decorator | 3 | Lead |
| S02-12 | `AuditService.record()` writing in the same transaction; basic `/audit` endpoint | 3 | Lead |
| S02-13 | Unit + integration tests for auth flows | 3 | Engineer |

**Acceptance criteria:**
- `POST /auth/register` creates user, Argon2id hashes password, audit row written.
- `POST /auth/login` returns session cookie; `GET /auth/me` returns user.
- Magic link single-use + expiry enforced.
- Last-5 password reuse rejected.
- Developer hitting an admin endpoint receives `FORBIDDEN_ROLE`.

**Demo:** Live registration, login, password reset, magic link, Google SSO. Show the audit log entries growing. Show a 403 from RBAC.

**Carry-over risk:**
- Google OAuth client setup may need product/legal coordination.
- Argon2id memory tuning on CI hardware.

**Dependencies / parallel:** None ahead. Some retro learnings from S01 land here.

---

### Sprint S03 — Consent Guard & Audit

**Sprint goal:** The Consent Guard exists, is type-safe, and is covered by the release-blocking decision matrix (5 states × 3 roles × 2 scopes). 2FA is functional.

**Maps to:** Phase 1 (Core Platform) — second half

**Team capacity used:** ~40 SP

**Stories:**

| ID | Title | SP | Owner |
|---|---|---|---|
| S03-01 | Migration — consent_states table (state + scoped flags) | 2 | Engineer |
| S03-02 | `ConsentGuard.assertCanView(viewer, subject, scope)` service | 5 | Lead |
| S03-03 | `ConsentDecision` type + repository contract requiring it for individual data | 3 | Lead |
| S03-04 | `consent_state` change → audit-transaction write | 2 | Engineer |
| S03-05 | **Consent decision matrix tests** — 5 × 3 × 2 = 30 cases | 5 | Lead |
| S03-06 | TOTP 2FA setup endpoint, secret generation, KMS-derived encryption | 5 | Engineer |
| S03-07 | TOTP verification at login (post-password) | 3 | Engineer |
| S03-08 | Recovery codes — generate 10, hash, show once, single-use, rotate-on-use | 5 | Engineer |
| S03-09 | Admin enforcement flag for 2FA (workspace-level setup deferred to S04 wiring) | 2 | Engineer |
| S03-10 | `/sessions` endpoints (list, revoke individual, revoke other) full implementation | 3 | Engineer |
| S03-11 | `/audit` paginated, filterable, admin-only | 3 | Lead |
| S03-12 | Security review checkpoint — Phase 1 threat model walkthrough | 2 | Lead |

**Acceptance criteria:**
- Consent matrix passes 100%. CI gate added.
- Repositories returning individual data refuse to compile without `ConsentDecision` parameter.
- 2FA flow end-to-end works; recovery code use rotates all codes + emails user.
- Threat model documented with no open critical findings.

**Demo:** Walk through the consent matrix output. Show a repository signature that won't compile without `ConsentDecision`. Live 2FA setup and login.

**Carry-over risk:**
- The repository-contract refactor (`ConsentDecision` parameter) may surface surprises in how downstream phases will consume it. Document patterns.

**Dependencies / parallel:** Blocks everything individual-data downstream. **Do not start parallel work that touches individual data before this sprint completes.**

---

### Sprint S04 — Workspace & Onboarding I

**Sprint goal:** A user can create a workspace, configure its settings (timezone, retention, schedule, holidays), and invite members. Invitation acceptance creates membership + consent state correctly.

**Maps to:** Phase 2 (Workspace & Onboarding) — first half

**Team capacity used:** ~42 SP

**Stories:**

| ID | Title | SP | Owner |
|---|---|---|---|
| S04-01 | Migration 0002 — workspaces, holiday_calendar, invitations | 3 | Engineer |
| S04-02 | Workspace slug generation (server-side, kebab + uniqueness + collision suffix) | 2 | Engineer |
| S04-03 | `POST /workspaces`, `PATCH /workspaces/:id`, `GET /workspaces/:id` | 5 | Engineer |
| S04-04 | Workspace logo upload (S3 multipart) | 3 | Engineer |
| S04-05 | Holiday calendar CRUD endpoints | 3 | Lead |
| S04-06 | Invitation creation (single + CSV bulk) with row-level error reporting | 5 | Lead |
| S04-07 | Invitation acceptance endpoint — creates membership + pending consent in one transaction | 5 | Lead |
| S04-08 | Member listing endpoint with consent state visibility | 3 | Engineer |
| S04-09 | Role change endpoint with admin-can't-orphan-workspace check | 3 | Engineer |
| S04-10 | Member removal (data retained, status flipped) | 2 | Engineer |
| S04-11 | Email send via transactional provider (Postmark/SES/SendGrid wrapper) | 3 | Lead |
| S04-12 | Tests: invite-accept-consent flow, CSV with mixed rows, role transfer | 5 | Both |

**Acceptance criteria:**
- New user can: register → create workspace → invite members by CSV → members accept → consent recorded.
- Audit log contains rows per invitation, acceptance, and role change.
- Invalid CSV rows return per-row errors in a 207-style response.

**Demo:** Live workspace creation, CSV invite with one bad row, member acceptance, role change.

**Carry-over risk:**
- Email deliverability setup (SPF/DKIM/DMARC) may need DevOps/domain coordination.

**Dependencies / parallel:** Auth/RBAC/Consent (S01-S03) complete.

---

### Sprint S05 — Onboarding II + Git OAuth

**Sprint goal:** Projects, privacy filters, report schedule, and leave entries work. GitHub OAuth flow connects an integration and lists repositories.

**Maps to:** Phase 2 finish + Phase 3 start

**Team capacity used:** ~44 SP

**Stories:**

| ID | Title | SP | Owner |
|---|---|---|---|
| S05-01 | Migration — projects, project_members, exclusion_rules, bot_accounts, leave_entries | 3 | Engineer |
| S05-02 | Project CRUD (create, edit, archive, schedule-delete, restore) | 5 | Engineer |
| S05-03 | Project membership and repo assignment endpoints | 3 | Engineer |
| S05-04 | Exclusion rules (paths, extensions, min-line threshold) endpoints | 3 | Engineer |
| S05-05 | Bot account list management | 2 | Engineer |
| S05-06 | Leave entries CRUD with admin/developer ownership decision implemented | 3 | Engineer |
| S05-07 | Report schedule configuration on workspace settings | 2 | Engineer |
| S05-08 | Scheduled job: project hard-delete after 30-day grace | 2 | Lead |
| S05-09 | Migration 0003 — integrations, repositories, webhooks, git_identities, webhook_failures, project_repos | 3 | Lead |
| S05-10 | GitHub OAuth client setup (App-based recommended) — state, PKCE, callback | 5 | Lead |
| S05-11 | Integration storage in secrets vault — token_ref pattern | 3 | Lead |
| S05-12 | Repository listing endpoint (fetch from GitHub API) | 3 | Lead |
| S05-13 | Git identity linking endpoints (`POST /memberships/:id/git-identities`) | 3 | Engineer |
| S05-14 | Phase 2 smoke test: Module 1 onboarding flow reproducible end-to-end (no webhook ingestion yet) | 3 | Both |

**Acceptance criteria:**
- The PRD's Module 1 onboarding flow is reproducible end-to-end in a smoke test except for actual webhook ingestion.
- Admin can connect GitHub OAuth and sees available repos.

**Demo:** Onboarding wizard run end-to-end with a real GitHub OAuth. Project creation with members and repos assigned.

**Carry-over risk:**
- GitHub App vs OAuth App decision could spill into S06 if not made.

**Dependencies / parallel:** S04 complete. Engineer can start Phase 3 schema work while lead finishes onboarding edge cases.

---

### Sprint S06 — Webhooks & Ingestion Skeleton

**Sprint goal:** GitHub + GitLab OAuth flows complete. Webhooks auto-register on selected repos, the receiver validates signatures, and raw payloads land in `raw_events`. Health badges and manual resync work. Ingestion skeleton (normalization queue) is wired but the handler is a stub.

**Maps to:** Phase 3 finish + Phase 4 start

**Team capacity used:** ~44 SP

**Stories:**

| ID | Title | SP | Owner |
|---|---|---|---|
| S06-01 | GitLab OAuth + PAT-based fallback flows | 5 | Lead |
| S06-02 | Webhook auto-registration job (idempotent) with retry/backoff | 5 | Engineer |
| S06-03 | Migration 0004 (initial) — raw_events table with monthly partitioning + indexes | 3 | Engineer |
| S06-04 | Partition maintenance job — creates next-month partition, drops past-retention | 3 | Engineer |
| S06-05 | GitHub webhook receiver — HMAC signature validation, fast-ACK pattern | 5 | Lead |
| S06-06 | GitLab webhook receiver — token validation | 3 | Lead |
| S06-07 | Webhook receiver pushes raw event to `raw_events` and enqueues `ingestion.normalize` (stub) | 3 | Engineer |
| S06-08 | Integration health badge state machine + `last_sync_at` updates | 3 | Engineer |
| S06-09 | Token expiry watcher job (hourly) — flags `token_expired`, notifies admin | 3 | Engineer |
| S06-10 | Manual resync endpoint | 2 | Engineer |
| S06-11 | Reconnect/Disconnect endpoints — webhooks deregistered on platform, data retained | 3 | Lead |
| S06-12 | Webhook receiver load test — 1000 events/min sustained for 5 min | 3 | Lead |
| S06-13 | Tests: signature validation (good + bad), replay idempotency, health badge transitions | 3 | Both |

**Acceptance criteria:**
- Push to a connected repo lands a row in `raw_events` within 1 second.
- Force-push raw event arrives (still no critical-alert handling yet — that's Phase 9).
- Signature validation rejects tampered payloads with `401`.
- Webhook receiver p95 latency < 200 ms in load test.

**Demo:** Live push to a sandbox repo → row appears in `raw_events` viewer.

**Carry-over risk:**
- GitLab OAuth quirks; PAT path may need extra coverage.
- Webhook receiver availability tuning may surface late.

**Dependencies / parallel:** S05 OAuth foundation. Engineer focused on receiver + storage; lead on disconnect/health and load test.

---

### Sprint S07 — Normalization & Classification

**Sprint goal:** The normalization worker consumes `raw_events`, resolves identities, dedups, enforces consent-paused suppression, strips source code, and persists `normalized_events` + `commits` + `pull_requests`. The AI commit classifier is wired with a stub adapter.

**Maps to:** Phase 4 (Ingestion & Normalization) — main pipeline

**Team capacity used:** ~44 SP

**Stories:**

| ID | Title | SP | Owner |
|---|---|---|---|
| S07-01 | Migration 0004 (continued) — normalized_events (with dedup unique index), commits, pull_requests, pr_reviews, pr_comments, unresolved_authors | 3 | Engineer |
| S07-02 | `sql/ingestion/*.sql` — insert/upsert queries with ON CONFLICT for dedup | 5 | Engineer |
| S07-03 | `ingestion.normalize` worker — payload mapping (GitHub + GitLab) to unified schema | 8 | Lead |
| S07-04 | Identity resolution against `git_identities`; unresolved bucket upsert | 3 | Engineer |
| S07-05 | **Consent-paused suppression** at normalization layer — drop events for paused developers before persisting individual data | 3 | Lead |
| S07-06 | Source-code stripping at ingestion boundary + assertion test | 5 | Lead |
| S07-07 | Exclusion rule application (paths, extensions, min-line threshold) | 3 | Engineer |
| S07-08 | Timezone normalization (workspace tz → `occurred_local_date`) | 2 | Engineer |
| S07-09 | Force-push detection + flag persisted (alerting deferred to Phase 9) | 2 | Engineer |
| S07-10 | Revert commit detection + classified as `chore` | 2 | Engineer |
| S07-11 | `LLMProvider` interface skeleton + deterministic stub classifier | 3 | Lead |
| S07-12 | `ingestion.classify` worker invoking the classifier + storing tag/confidence | 3 | Lead |
| S07-13 | Tests: idempotent replay, consent-paused drop, source-code strip, identity resolution + retroactive attribution | 5 | Both |

**Acceptance criteria:**
- Replay the same webhook payload 5× → exactly one row in `normalized_events`.
- A paused developer's commit is **not** persisted to `normalized_events` (test asserts the row count).
- Source-code content stripped before storage (assertion against persisted JSONB).
- Exclusion rules correctly drop matching commits.

**Demo:** Push 10 commits to sandbox; show normalized rows appear with correct dedup, identity, intent (stub), and exclusion handling.

**Carry-over risk:**
- Edge-case payloads from real repos (force-push to default, squash merges) may need follow-up patches.

**Dependencies / parallel:** S06 (receiver) done. Lead drives the normalization core; engineer drives schema + supporting workers.

---

### Sprint S08 — Backfill & Sync Health

**Sprint goal:** Historical backfill (30/60/90 days) runs successfully on real repos, respecting rate limits. Polling fallback works. Sync health states (Healthy/Degraded/Failed) are accurate. The ingestion pipeline is production-ready end-to-end.

**Maps to:** Phase 4 finish

**Team capacity used:** ~40 SP

**Stories:**

| ID | Title | SP | Owner |
|---|---|---|---|
| S08-01 | `ingestion.backfill` worker — paginated API fetch (GitHub + GitLab) with progress tracking | 8 | Lead |
| S08-02 | Per-integration rate-limit token bucket | 5 | Lead |
| S08-03 | `ingestion.poll` worker — scheduled every 15–60 min per workspace config | 5 | Engineer |
| S08-04 | `repositories.last_sync_at` + `repositories.health` state machine | 3 | Engineer |
| S08-05 | Admin "merge identities" tool — retroactively attribute unresolved authors | 5 | Engineer |
| S08-06 | Webhook failure → polling fallback path | 3 | Engineer |
| S08-07 | Backfill UI progress endpoint (data the frontend polls) | 2 | Engineer |
| S08-08 | Sync error log endpoint for admin visibility | 2 | Engineer |
| S08-09 | Load test: backfill a 90-day, 5000-commit repo | 3 | Lead |
| S08-10 | Phase 4 exit smoke test: full pipeline (webhook → raw → normalized → commit) for a 1-week real repo simulation | 5 | Both |

**Acceptance criteria:**
- Backfill of a 90-day-old repo completes without rate-limit failures.
- Polling fallback ingests events when webhooks are simulated down.
- Replay of last week's webhooks does not double-count.
- Identity merge attributes all unresolved events for the merged identity.

**Demo:** Trigger backfill on a sandbox repo; show progress to completion. Simulate webhook failure → polling picks up the events.

**Carry-over risk:**
- GitHub/GitLab rate-limit edge cases; consider rate-limit observation dashboards as a follow-up.

**Dependencies / parallel:** S07 done. This sprint closes Phase 4.

---

### Sprint S09 — Metrics Aggregates

**Sprint goal:** Developer/project/team daily and weekly aggregate tables populate correctly from normalized events. Bus factor, collaboration density, PR cycle metrics computed.

**Maps to:** Phase 5 (Metrics Engine) — aggregates

**Team capacity used:** ~42 SP

**Stories:**

| ID | Title | SP | Owner |
|---|---|---|---|
| S09-01 | Migration 0005 — dev_daily_aggregates, dev_weekly_aggregates, project_aggregates, team_aggregates with indexes | 3 | Engineer |
| S09-02 | `sql/metrics/upsert_dev_daily.sql` + `select_dev_daily_range.sql` + repository | 3 | Engineer |
| S09-03 | `metrics.recompute_daily` worker — runs after normalization triggers | 5 | Lead |
| S09-04 | Project daily aggregate computation (commits, contributors, PR cycle time, oldest open PR, concentration index) | 5 | Engineer |
| S09-05 | Team daily aggregate computation (active/inactive count, bus factor via window function, collaboration density, PR merge rate) | 5 | Lead |
| S09-06 | Weekly aggregate roll-up worker (end-of-week per timezone) | 5 | Engineer |
| S09-07 | Streak count computation across week boundaries | 3 | Engineer |
| S09-08 | Intent distribution storage (JSONB per period) | 2 | Engineer |
| S09-09 | Performance: EXPLAIN ANALYZE on aggregate queries, indexes tuned | 5 | Lead |
| S09-10 | Tests: synthetic fixtures producing known aggregate values; bus factor with 2-developer concentration; cross-week streaks | 5 | Both |

**Acceptance criteria:**
- After a week of ingested data, all aggregate tables populated correctly.
- Bus factor computation matches hand-calculated expectation on fixture data.
- Aggregate queries meet performance budgets on representative data.

**Demo:** Run aggregates on a seed dataset; show the row counts and a hand-computed verification.

**Carry-over risk:**
- Timezone edge cases (DST boundaries) may need explicit fixtures.

**Dependencies / parallel:** S08 ingestion stable. Aggregates feed everything downstream.

---

### Sprint S10 — Commit Context Score

**Sprint goal:** The proprietary Commit Context Score (CCS) is computed daily per developer over the trailing 14-day window. All five sub-scores work. Weights are workspace-configurable. Visibility rules (developer always sees breakdown; manager needs consent) are enforced at the read API.

**Maps to:** Phase 5 finish

**Team capacity used:** ~42 SP

**Stories:**

| ID | Title | SP | Owner |
|---|---|---|---|
| S10-01 | Migration — commit_context_scores, score_weights | 2 | Engineer |
| S10-02 | Consistency sub-score (regularity over 14 days) | 5 | Engineer |
| S10-03 | Depth sub-score (avg lines per commit, inverted-U curve) | 3 | Engineer |
| S10-04 | Review Participation sub-score (reviews_given / max(prs_authored,1)) | 3 | Engineer |
| S10-05 | Spread sub-score (variety of files/modules) | 3 | Engineer |
| S10-06 | Message Quality sub-score using AI provider + `message_quality_cache` | 5 | Lead |
| S10-07 | Composite score with admin-configurable weights + snapshot in `weights_used` | 3 | Lead |
| S10-08 | 7-day and 30-day trend deltas | 2 | Engineer |
| S10-09 | `metrics.recompute_score` worker triggered post-daily-aggregate | 3 | Lead |
| S10-10 | Skip computation for developers with <3 active days in window | 2 | Lead |
| S10-11 | Score read endpoint with consent-guard projection (sub-scores hidden without consent) | 3 | Lead |
| S10-12 | Score weights admin endpoint | 3 | Engineer |
| S10-13 | Tests: deterministic fixture → expected score ±0.5; weight change moves score in expected direction; <3 active days returns null | 5 | Both |

**Acceptance criteria:**
- After Phase 4 ingestion, `commit_context_scores` populated for all active developers with ≥3 active days.
- Manager fetching a developer's score trend gets it; fetching sub-scores without consent gets `CONSENT_NOT_GRANTED`.
- Weight change produces deterministic recompute on next cycle.

**Demo:** Show score for a sample developer with full sub-score breakdown (developer view) vs trend-only (non-consented manager view).

**Carry-over risk:**
- Message-quality AI cost. May need batching and caching tuning during S11.

**Dependencies / parallel:** S09 aggregates. Lead drives composite + AI integration; engineer drives sub-scores.

---

### Sprint S11 — AI Layer & Insights

**Sprint goal:** Provider-agnostic LLM interface with the real provider adapter in place. Daily insights (developer/project/team) are generated, persisted with confidence and source links, and respect plan gating + consent.

**Maps to:** Phase 6 (AI Layer) — first half

**Team capacity used:** ~42 SP

**Stories:**

| ID | Title | SP | Owner |
|---|---|---|---|
| S11-01 | Migration 0006 — prompt_templates, insights, forecasts, nl_query_history, message_quality_cache | 3 | Engineer |
| S11-02 | `LLMProvider` interface — formal type definitions for all methods | 3 | Lead |
| S11-03 | First real provider adapter (per Appendix-A decision) | 5 | Lead |
| S11-04 | Provider config + swap mechanism — verified by smoke test against a mock second adapter | 3 | Lead |
| S11-05 | Prompt template loader by `(key, version)` from DB | 3 | Lead |
| S11-06 | Replace Phase-4 classification stub with real provider call (caching by hash) | 3 | Engineer |
| S11-07 | `ai.daily_insights` worker — runs after metrics complete; per-developer/project/team | 5 | Lead |
| S11-08 | Insight type + severity tagging + `source_data_ref` linkage | 3 | Engineer |
| S11-09 | Consent-aware insight surfacing (named only with consent) | 3 | Lead |
| S11-10 | Plan gating — Starter = team-level only; Growth = full | 3 | Engineer |
| S11-11 | Per-workspace + global cost cap; alerts at 80% | 5 | Engineer |
| S11-12 | Insight feedback endpoint (`POST /insights/:id/feedback`) | 2 | Engineer |
| S11-13 | Tests: provider swap (mock A → mock B); plan gating; cost cap; consent surfacing | 5 | Both |

**Acceptance criteria:**
- Daily insights generated from real ingested data.
- Switching provider config swaps adapters with no code changes (smoke test passes).
- Plan-gated AI features return `FEATURE_NOT_IN_PLAN` for ineligible workspaces.
- Cost cap halts AI calls at the configured ceiling.

**Demo:** Insight generated for a sample workspace; show the source_data_ref linking back to underlying metrics. Show provider swap.

**Carry-over risk:**
- Default LLM provider decision is a PRD Appendix-A item — must be resolved before S11.

**Dependencies / parallel:** S10 done. Score and AI workstreams converge here.

---

### Sprint S12 — AI Narratives, Forecasting & NL Query

**Sprint goal:** Weekly developer narratives generate with tone guardrails. Forecasting models (pace, inactivity, PR backlog) run weekly. NL Query works with mandatory consent scrubbing.

**Maps to:** Phase 6 finish

**Team capacity used:** ~42 SP

**Stories:**

| ID | Title | SP | Owner |
|---|---|---|---|
| S12-01 | `ai.weekly_narrative` worker — second-person, constructive, one actionable suggestion | 5 | Lead |
| S12-02 | Tone guardrail — regex + lightweight classifier; regenerate on failure | 5 | Lead |
| S12-03 | `ai.forecast` worker (project pace, inactivity risk, PR backlog) with confidence levels | 5 | Engineer |
| S12-04 | `POST /nl-query` endpoint — manager-only, Growth-plan-only | 3 | Lead |
| S12-05 | NL Query intent parsing (lightweight heuristics + LLM classification) | 5 | Lead |
| S12-06 | NL Query data scoping with consent guard applied **before** LLM call | 5 | Lead |
| S12-07 | NL Query anonymous handle substitution; `consent_decisions` persisted | 3 | Lead |
| S12-08 | NL Query history endpoint | 2 | Engineer |
| S12-09 | Prompt template admin endpoints (`POST /admin/prompt-templates`, activate version) | 3 | Engineer |
| S12-10 | Tests: NL query that would name a non-consented developer → returns anonymous handles; consent_decisions row written; tone guardrail forces regenerate | 5 | Both |
| S12-11 | Phase 6 exit security review checkpoint | 2 | Lead |

**Acceptance criteria:**
- Weekly narratives generate constructively with no PRD-disallowed phrasing.
- NL Query handles a benchmark set of 20 representative questions with consent enforcement intact.
- Forecasts include confidence labels.

**Demo:** Live NL Query session showing consent scrubbing in action. Weekly narrative for a sample developer.

**Carry-over risk:**
- Tone guardrail false positives/negatives may need calibration during S13–S14 beta.

**Dependencies / parallel:** S11 done. This closes Phase 6.


---

### Sprint S13 — Daily Reports

**Sprint goal:** Daily reports generate on schedule per workspace timezone, with consent-aware sections (per-member for consented, aggregate row for non-consented). Email + in-app delivery work. PDF export works.

**Maps to:** Phase 7 (Reports) — daily

**Team capacity used:** ~42 SP

**Stories:**

| ID | Title | SP | Owner |
|---|---|---|---|
| S13-01 | Migration 0007 — reports, report_sections, report_deliveries | 3 | Engineer |
| S13-02 | `reports.daily.trigger` repeatable job — timezone-aware per workspace | 5 | Lead |
| S13-03 | `reports.daily.generate` worker — collect metrics, apply consent, compose payload | 8 | Lead |
| S13-04 | Per-member section (consented) + aggregate row (non-consented) projection | 3 | Lead |
| S13-05 | Project summary + risk-flags section composition (anomalies stubbed for now) | 3 | Engineer |
| S13-06 | HTML email template with inline-rendered charts (chartjs-node-canvas or Playwright pre-render) | 5 | Engineer |
| S13-07 | PDF rendering via headless browser; dedicated worker pool | 5 | Engineer |
| S13-08 | `reports.delivery` worker — email + in-app, bounce tracking | 3 | Engineer |
| S13-09 | Holiday/weekend handling — skip on zero activity, hold weekend for Monday roll-up, leave-aware | 3 | Lead |
| S13-10 | Report history endpoints (`GET /reports`, `GET /reports/:id`, `GET /reports/:id/pdf`) | 3 | Engineer |
| S13-11 | Tests: per-member consent enforcement; holiday skip; idempotent regenerate; bounce → status update | 5 | Both |

**Acceptance criteria:**
- Daily report at the configured time per workspace timezone, delivered by email, with correct consent enforcement.
- PDF downloads via signed S3 URL.
- Re-running `reports.daily.generate` for same workspace/date is idempotent.

**Demo:** Live daily report delivered to a sample workspace inbox.

**Carry-over risk:**
- PDF rendering memory tuning may need follow-up.
- DST transitions during the sprint window.

**Dependencies / parallel:** S12 (AI for summaries). Lead drives generator + scheduling; engineer drives templates + delivery.

---

### Sprint S14 — Weekly Reports + Dashboards I

**Sprint goal:** Weekly digest generates on Friday evening per workspace, including AI narratives. First batch of KPI Dashboard endpoints (team view, project view) functional with caching.

**Maps to:** Phase 7 finish + Phase 8 start

**Team capacity used:** ~42 SP

**Stories:**

| ID | Title | SP | Owner |
|---|---|---|---|
| S14-01 | `reports.weekly.trigger` + `reports.weekly.generate` workers | 5 | Lead |
| S14-02 | Weekly digest sections — velocity trend, top contributor by CCS, most improved (consent-gated), project momentum, PR health | 5 | Lead |
| S14-03 | Developer weekly narrative delivery (developer always; manager only with consent) | 3 | Lead |
| S14-04 | Team Heartbeat Summary — composite team energy score, sync vs independent | 3 | Engineer |
| S14-05 | Migration 0008 — saved_layouts | 1 | Engineer |
| S14-06 | `GET /dashboard/team` endpoint with consent-aware aggregation | 5 | Lead |
| S14-07 | `GET /dashboard/team/today-pulse` endpoint composing AI summary | 3 | Lead |
| S14-08 | `GET /dashboard/project/:projectId` endpoint | 3 | Engineer |
| S14-09 | Redis cache layer with consent fingerprint in key (per TRD §14.3) | 5 | Lead |
| S14-10 | Saved layouts CRUD (`GET/POST/PATCH/DELETE /layouts`) | 3 | Engineer |
| S14-11 | Tests: cache invalidation on consent change; weekly digest reproducible; layout persistence | 5 | Both |

**Acceptance criteria:**
- Weekly digest delivered Friday in each workspace's timezone with AI narratives.
- `GET /dashboard/team` returns aggregates with sub-second p95 latency on warm cache.
- Consent change for one developer flushes only individual-keyed entries.

**Demo:** Weekly digest email + dashboard team view.

**Carry-over risk:**
- Cache key design for layouts vs aggregates — may need a revisit if invalidation logic is tricky.

**Dependencies / parallel:** S13 reports. Engineer can start dashboard endpoints in parallel with weekly digest.

---

### Sprint S15 — Dashboards II + Anomalies I

**Sprint goal:** Individual KPIs, comparative views, leaderboard endpoints functional. First batch of anomaly detection rules (inactivity, force push) operational.

**Maps to:** Phase 8 finish + Phase 9 start

**Team capacity used:** ~42 SP

**Stories:**

| ID | Title | SP | Owner |
|---|---|---|---|
| S15-01 | `GET /dashboard/individual/:membershipId` with consent projection (score trend always; full KPIs only with consent) | 5 | Lead |
| S15-02 | `GET /dashboard/individual/:membershipId/score-trend` | 2 | Engineer |
| S15-03 | Active hours heatmap query (day-of-week × hour-of-day) | 3 | Engineer |
| S15-04 | `GET /dashboard/compare/developers` — 2–5 developers, consent required each | 3 | Engineer |
| S15-05 | `GET /dashboard/compare/projects` — 2–3 projects | 3 | Engineer |
| S15-06 | `GET /dashboard/leaderboard` — card view with badges, consented developers only | 3 | Engineer |
| S15-07 | Working-day normalization for comparative views | 2 | Engineer |
| S15-08 | Consent matrix tests for all dashboard endpoints (release-blocking) | 5 | Lead |
| S15-09 | Migration 0009 — anomalies, anomaly_rules | 2 | Engineer |
| S15-10 | `anomaly.inactivity` worker — daily per developer with leave/holiday/PR activity suppression | 5 | Lead |
| S15-11 | `anomaly.force_push` — triggered by ingestion flag; critical severity; immediate notification stub | 3 | Lead |
| S15-12 | `anomaly.large_diff` — per commit, vs developer's 30-day average | 3 | Engineer |
| S15-13 | Anomaly rules admin endpoints (`GET/PATCH /workspaces/:id/anomaly-rules`) | 2 | Engineer |
| S15-14 | Tests: dashboard consent matrix; anomaly inactivity suppression; force-push severity | 5 | Both |

**Acceptance criteria:**
- All dashboard endpoints implemented and consent-matrix-tested.
- Leaderboard never includes non-consented developers; card-view layout enforced.
- Force-push triggers a critical anomaly row.

**Demo:** Dashboard tour (team + individual + comparative + leaderboard). Trigger a force-push in sandbox → critical anomaly appears.

**Carry-over risk:**
- Comparative views with many widgets may have N+1 risk; reviewers must verify.

**Dependencies / parallel:** S14 done. Lead drives individual + consent matrix; engineer drives comparative + anomalies.

---

### Sprint S16 — Anomalies II + Notifications

**Sprint goal:** All remaining anomaly rules implemented. Full notification system (in-app + email + push with preferences, quiet hours, batching) functional. Critical anomalies fan out to immediate emails.

**Maps to:** Phase 9 finish + Phase 11 (Notifications)

**Team capacity used:** ~42 SP

**Stories:**

| ID | Title | SP | Owner |
|---|---|---|---|
| S16-01 | `anomaly.pr_stale` — hourly job for open PRs > threshold with no review | 3 | Engineer |
| S16-02 | `anomaly.pr_merged_no_review` — on merge events | 2 | Engineer |
| S16-03 | `anomaly.project_inactivity` — 3+ consecutive working days zero commits | 2 | Engineer |
| S16-04 | `anomaly.concentration` — single developer >80% in 7-day window | 2 | Engineer |
| S16-05 | Anomaly severity routing (critical→immediate, warning→daily digest, info→log) | 3 | Engineer |
| S16-06 | Anomaly listing/acknowledgement endpoints | 2 | Engineer |
| S16-07 | Migration 0011 — notifications, notification_preferences, push_tokens, batched_outbox | 3 | Lead |
| S16-08 | `notifications.enqueue` worker — preference + quiet-hours + frequency logic | 5 | Lead |
| S16-09 | `notifications.deliver.email` — transactional provider call, bounce tracking | 3 | Lead |
| S16-10 | `notifications.deliver.push` — FCM integration | 3 | Lead |
| S16-11 | `notifications.batch.flush` — scheduled batch summary composition | 3 | Engineer |
| S16-12 | `notifications.retention` — daily purge of 90+ days | 1 | Engineer |
| S16-13 | Notification preferences endpoints + mobile push-token registration | 3 | Engineer |
| S16-14 | Email deliverability setup (SPF/DKIM/DMARC, warmed sender) | 3 | Lead |
| S16-15 | Tests: quiet hours defer non-critical, critical bypasses; batched produces single summary; preference change effective immediately | 5 | Both |

**Acceptance criteria:**
- All anomaly types from PRD 8 produce correct severity + routing.
- Notification preferences honoured per-user, per-type, per-channel.
- Push to mobile device works against FCM in staging.

**Demo:** Trigger each anomaly type; show resulting notifications. Walk through preference UI.

**Carry-over risk:**
- Email warming may continue into S17. Push notifications need real device test.

**Dependencies / parallel:** S15. Lead drives notifications; engineer drives remaining anomaly rules.

---

### Sprint S17 — Developer Personal View

**Sprint goal:** Developer Personal View (PRD Module 9) backend complete: personal dashboard, Transparency Mode, goals, kudos, skill profile, "My Week in Code." Mobile app can consume these endpoints.

**Maps to:** Phase 10 (Developer Personal Features)

**Team capacity used:** ~42 SP

**Stories:**

| ID | Title | SP | Owner |
|---|---|---|---|
| S17-01 | Migration 0010 — personal_goals, kudos, skill_profiles, flag_notes | 3 | Engineer |
| S17-02 | `GET /me/dashboard` — developer's own metrics, activity heatmap, intent breakdown | 5 | Lead |
| S17-03 | `GET /me/week-in-code` — latest weekly narrative (always available to self) | 2 | Lead |
| S17-04 | `GET /me/transparency` — full CCS breakdown with source data refs | 3 | Lead |
| S17-05 | Flag notes — `POST /me/transparency/notes`, `PATCH .../share` | 3 | Engineer |
| S17-06 | Goals — full CRUD + automatic progress tracking | 5 | Engineer |
| S17-07 | `personal.goal_progress` worker — daily progress updates from `dev_daily_aggregates` | 3 | Engineer |
| S17-08 | Kudos endpoints — `POST /kudos`, `GET /me/kudos`, `GET /team/kudos` | 3 | Engineer |
| S17-09 | Skill profile derivation (uses AI provider's skill-dimension assessment) | 5 | Lead |
| S17-10 | `personal.skill_profile.recompute` worker (weekly) | 3 | Lead |
| S17-11 | Skill profile share toggle (`PATCH /me/skill-profile/share`) | 2 | Engineer |
| S17-12 | Tests: `/me/*` rejects requests for other developers' data; skill profile not visible to manager without share toggle | 5 | Both |

**Acceptance criteria:**
- Developer mobile app (Phase 0+ scaffold) can fetch all `/me/*` endpoints.
- Manager attempting `/me/dashboard` for another developer receives 403.
- Skill profile shared with manager → visible in dashboard; not shared → hidden.

**Demo:** Mobile app walkthrough of developer personal view.

**Carry-over risk:**
- Skill dimensions decision is a PRD Appendix-A open item — must be resolved before S17.

**Dependencies / parallel:** Phase 6 AI (S11–S12). Mobile team can build screens in parallel with backend.

---

### Sprint S18 — Settings & Admin

**Sprint goal:** All admin controls per PRD Module 11 functional — AI settings, score weights, report settings, scheduled exports configuration, pseudonymisation flag, admin transfer. Audit log CSV export.

**Maps to:** Phase 12 (Settings & Admin)

**Team capacity used:** ~38 SP (lighter sprint allowing recovery + groomings for billing)

**Stories:**

| ID | Title | SP | Owner |
|---|---|---|---|
| S18-01 | Migration 0012 — workspace_ai_settings, scheduled_exports, workspace_flags | 3 | Engineer |
| S18-02 | AI settings endpoints (enable toggle, frequency, sensitivity) | 3 | Lead |
| S18-03 | Score weights endpoints (validate sum=1.0, snapshot on change) | 3 | Engineer |
| S18-04 | Report settings endpoints (delivery time, digest day, sections, recipients per project) | 3 | Engineer |
| S18-05 | Scheduled export configuration endpoints | 3 | Engineer |
| S18-06 | Workspace pseudonymisation flag + display transform utility | 5 | Lead |
| S18-07 | Admin transfer endpoint with workspace-cannot-be-orphaned check | 3 | Engineer |
| S18-08 | Leaderboard enabled/disabled flag wiring | 2 | Engineer |
| S18-09 | Developer card enabled/disabled flag wiring | 2 | Engineer |
| S18-10 | Audit log CSV export endpoint | 3 | Engineer |
| S18-11 | Audit log filterable views (by actor, action type, date range) | 3 | Engineer |
| S18-12 | Tests: score weight change → next recompute uses new weights; pseudonymisation flips display everywhere; admin transfer protections | 5 | Both |

**Acceptance criteria:**
- All PRD Module 11 settings functional via the API.
- Pseudonymisation flag affects dashboards, reports, notifications, exports consistently.
- Score weights effective on next recompute; existing scores remain pinned to their snapshot.

**Demo:** Settings tour. Flip pseudonymisation and show name swap across surfaces.

**Carry-over risk:**
- Pseudonymisation coverage — easy to miss a surface. Add a checklist.

**Dependencies / parallel:** Phases 5/6/11 for the surfaces being affected. Mostly straightforward CRUD.

---

### Sprint S19 — Billing I (Stripe + Plans)

**Sprint goal:** Stripe billing integrated with three plans, 14-day trial, plan enforcement at all gates. Trial reminders schedule correctly.

**Maps to:** Phase 13 (Billing) — first half

**Team capacity used:** ~42 SP

**Stories:**

| ID | Title | SP | Owner |
|---|---|---|---|
| S19-01 | Migration 0013 — subscriptions, invoices, payment_attempts | 3 | Engineer |
| S19-02 | Plan capability map in code (`plans.free/starter/growth`) | 2 | Lead |
| S19-03 | `PlanGuard` middleware/decorator on plan-gated endpoints | 5 | Lead |
| S19-04 | Seat-limit + repo-limit enforcement at invite and repo-select boundaries | 3 | Engineer |
| S19-05 | Graceful error responses (`PLAN_LIMIT_*`, `FEATURE_NOT_IN_PLAN` with `upgrade_to`) | 2 | Engineer |
| S19-06 | Stripe customer + subscription creation flow | 5 | Lead |
| S19-07 | Stripe Checkout session creation for upgrades | 3 | Lead |
| S19-08 | Stripe Customer Portal session for card/billing management | 3 | Engineer |
| S19-09 | `POST /stripe/webhook` receiver with signature verification | 5 | Lead |
| S19-10 | `billing.stripe_webhook` handler — idempotent on `stripe_event_id` | 5 | Lead |
| S19-11 | `billing.trial_reminders` repeatable job (day 7 + day 12) | 2 | Engineer |
| S19-12 | Trial start endpoint (no card required) + 14-day countdown logic | 3 | Engineer |
| S19-13 | Tests: webhook idempotency on replay; plan-gated endpoint blocks ineligible workspace; trial reminders queued correctly | 5 | Both |

**Acceptance criteria:**
- New workspace can start trial without card; trial reminders fire on schedule.
- Stripe Checkout upgrade flow completes and activates the plan.
- Plan-gated endpoint returns graceful error for ineligible workspaces.

**Demo:** Trial-to-upgrade walkthrough via Stripe test mode.

**Carry-over risk:**
- Stripe webhook signature setup (production keys, not test keys, need vault wiring).

**Dependencies / parallel:** Phases 1, 2. This phase is largely independent — could have been parallelized with earlier sprints. Sequenced here to allow earlier focus on product.

---

### Sprint S20 — Billing II + Exports

**Sprint goal:** Payment retry logic + grace-period downgrade. Annual billing. Reporting and export pipeline (CSV/PDF/scheduled exports/shareable snapshots) complete.

**Maps to:** Phase 13 finish + Phase 14 (Reporting & Export)

**Team capacity used:** ~42 SP

**Stories:**

| ID | Title | SP | Owner |
|---|---|---|---|
| S20-01 | `billing.payment_retry` — 3 retries over 7 days with notifications | 5 | Lead |
| S20-02 | `billing.downgrade_on_failure` — flip to Free + grace status + notifications | 3 | Lead |
| S20-03 | Annual billing — 10 months price, configured in Stripe + verified | 3 | Engineer |
| S20-04 | Invoice history endpoint (`GET /workspaces/:id/invoices`) | 2 | Engineer |
| S20-05 | Cancellation flow (`POST .../cancel`) + exit survey hook | 3 | Engineer |
| S20-06 | Migration 0014 — export_jobs, shareable_snapshots | 2 | Engineer |
| S20-07 | `export.csv` worker — streaming row writer with consent guard per row | 5 | Lead |
| S20-08 | CSV export endpoints (metrics, developer summary, project summary, anomaly log) | 3 | Engineer |
| S20-09 | `export.scheduled` worker — composes + emails per Phase 12 jobs | 3 | Engineer |
| S20-10 | Shareable snapshot generation — materialize current dashboard, apply consent, persist as JSONB | 5 | Lead |
| S20-11 | Snapshot retrieval endpoint (token-based, expires after 30 days) | 3 | Engineer |
| S20-12 | `export.cleanup` daily worker — purge expired snapshots and old artifacts | 2 | Engineer |
| S20-13 | Tests: payment retry exhaustion → grace downgrade; CSV row-level consent; snapshot frozen after consent revocation; expired snapshot returns 410 | 5 | Both |

**Acceptance criteria:**
- Payment failure triggers retries; exhaustion downgrades to Free with grace status.
- CSV exports of non-consented developer rows return aggregated only.
- Snapshot created today still renders the same after a tomorrow's consent revocation.

**Demo:** Simulate failed payment → see retries → final downgrade. Generate a snapshot, share link, open in incognito.

**Carry-over risk:**
- Stripe production currency support if anything beyond USD needed.

**Dependencies / parallel:** S19, S13/S14 reports.

---

### Sprint S21 — Security Hardening & GDPR

**Sprint goal:** Full 2FA admin enforcement, GDPR data export + deletion workers, encrypted TOTP secrets verified, third-party security review checkpoint, all PRD Module 14 features complete.

**Maps to:** Phase 15 (Security Hardening & GDPR)

**Team capacity used:** ~38 SP (allow time for security review)

**Stories:**

| ID | Title | SP | Owner |
|---|---|---|---|
| S21-01 | Migration 0015 — totp_recovery_codes (if not already), gdpr_requests | 2 | Engineer |
| S21-02 | Admin enforcement of 2FA for manager/admin roles + 7-day grace period | 3 | Lead |
| S21-03 | TOTP secret KMS-derived key audit + rotation procedure | 3 | Lead |
| S21-04 | GDPR export worker — compile attributable data across the workspace into a ZIP | 5 | Lead |
| S21-05 | GDPR export endpoint + signed-URL delivery | 3 | Engineer |
| S21-06 | GDPR deletion worker — anonymize attributable rows in one transaction | 5 | Lead |
| S21-07 | GDPR 30-day SLA tracking + alerting | 3 | Engineer |
| S21-08 | DPA template stored + linked from onboarding consent flow | 2 | Engineer |
| S21-09 | Pseudonymisation coverage audit (every surface) | 3 | Engineer |
| S21-10 | Third-party security review or formal internal threat model walkthrough | 5 | Lead |
| S21-11 | Penetration test of webhook receivers, auth, session, billing webhook | 3 | Lead |
| S21-12 | Tests: GDPR deletion leaves no `author_membership_id` reference; recovery code reuse rejected; admin 2FA enforcement | 5 | Both |

**Acceptance criteria:**
- All PRD Module 14 features pass acceptance tests.
- Threat model documented with no open critical issues.
- GDPR deletion verified end-to-end on staging.

**Demo:** Run a GDPR export and a GDPR deletion on a sandbox workspace.

**Carry-over risk:**
- Security review findings may require remediation sprints. Reserve capacity in S22 or contingency sprints.

**Dependencies / parallel:** All prior. Engineer can start on Phase 16 in parallel.

---

### Sprint S22 — Team Health + Launch Prep

**Sprint goal:** Team Health module complete. Load tests passed. Runbooks written. Beta gating ready. Release criteria met.

**Maps to:** Phase 16 (Team Health) + Phase 17 (Performance, Load Test, Launch Prep)

**Team capacity used:** ~44 SP

**Stories:**

| ID | Title | SP | Owner |
|---|---|---|---|
| S22-01 | Migration 0016 — team_pulse_snapshots, collaboration_edges | 2 | Engineer |
| S22-02 | `teamhealth.pulse.compute` weekly worker — cycle time, throughput, WIP, energy score | 5 | Engineer |
| S22-03 | `teamhealth.collab.compute` — reviewer→author edge counts; consent-governed display | 5 | Lead |
| S22-04 | `teamhealth.bottleneck.scan` — stuck PRs, single-reviewer, single-contributor | 3 | Engineer |
| S22-05 | `teamhealth.workload.assess` — AI team-framed observations (never individual judgment) | 3 | Lead |
| S22-06 | Team Health endpoints (`/teamhealth/pulse`, `/collaboration-graph`, `/bottlenecks`, `/workload-insights`) | 3 | Engineer |
| S22-07 | Webhook receiver load test — 1000 events/min sustained 30 min | 3 | Lead |
| S22-08 | Dashboard read load test — 50 concurrent managers | 3 | Engineer |
| S22-09 | Report generation storm test — 100 workspaces same hour | 3 | Lead |
| S22-10 | DB backup + restore drill on staging | 3 | Lead |
| S22-11 | Runbook completion (deploy/rollback, backup/restore, DLQ replay, secret rotation, partition drop) | 5 | Both |
| S22-12 | Status page setup; on-call rotation defined; alerting tested | 3 | Lead |
| S22-13 | Release criteria checklist verified (Backend Plan §26) | 2 | Lead |

**Acceptance criteria:**
- All load test targets met (per Backend Plan §23.1).
- Backup restore verified on staging.
- All runbooks complete and reviewed.
- Release criteria checklist 100% green.

**Demo:** Run the full launch checklist live. Show grafana under simulated load.

**Carry-over risk:**
- Load test findings may force optimization work — handled in contingency sprints S23/S24.

**Dependencies / parallel:** All prior.

---

## 4. Cross-Sprint Workstreams

These are not phase-aligned — they run continuously and are explicitly tracked.

### 4.1 Consent test matrix

The release-blocking matrix begins in S03 and grows with every individual-data feature. **Each engineer adding a new individual-data endpoint MUST extend the matrix in the same sprint** — never as a follow-up.

**Sprint cost:** 1–3 SP per sprint for matrix extension (already factored into individual stories).

### 4.2 PRD Appendix A open items

Resolution timeline:

| Open item | Resolve by sprint | Reason |
|---|---|---|
| Default LLM provider | **S10** | Required for S11 AI Layer |
| Commit Context Score default weights | **S09** | Required for S10 score computation |
| Skill profile 5 dimensions | **S16** | Required for S17 |
| Leave entry ownership | **S04** | Required for S05 leave endpoints |
| NL query plan tier | **S11** | Required for S12 plan gating |
| Consent scope granularity | **S02** | Required for S03 guard |
| Pseudonymisation default | **S17** | Required for S18 |
| Data deletion SLA hard vs best-effort | **S20** | Required for S21 |

**Owner:** Backend lead + product owner. Resolution recorded as an ADR.

### 4.3 Documentation

- ADRs are written in the sprint where the decision is made.
- Runbooks are written incrementally, finalized in S22.
- OpenAPI is updated in the same PR as any endpoint change.

### 4.4 Observability dashboards

Each sprint adds one or two operational dashboards as the relevant workload comes online (ingestion in S07/S08, AI cost in S11, reports in S13, billing in S19, etc.).

---

## 5. Contingency, Buffer & Risk

### 5.1 Buffer sprints (S23, S24)

Two buffer sprints are reserved post-S22 for:

- Load test remediation
- Beta feedback fixes (3+ real teams × 4 weeks; Backend Plan §17.5)
- Security review remediation
- Any phase that slipped

These are **not** for new features. If they're not needed, the team launches earlier.

### 5.2 Slippage management

If a sprint slips:

- **Up to 20% over-commit slip**: carry incomplete stories at original SP to next sprint; do not re-estimate.
- **20–40% slip**: in the retro, identify the cause (under-estimation, scope creep, blocker). Adjust next sprint's commitment.
- **>40% slip**: escalate. Trigger a roadmap review with the backend lead and product owner. Buffer sprints may be consumed early.

### 5.3 High-risk sprints

| Sprint | Why high risk | Mitigation |
|---|---|---|
| S01 | Bootstrap unknowns (pgtyped, CI, infrastructure) | Light commitment, time-box uncertainties |
| S03 | Consent Guard correctness is critical | Two-reviewer rule; consent matrix as objective gate |
| S06 | Webhook receiver availability + signature edge cases | Load test in-sprint; signature tests with real-world fixtures |
| S07 | Normalization complexity (GitHub + GitLab unification) | Pair on payload mapping; record fixtures from production-like repos |
| S11 | AI provider quirks | Default provider chosen and tested before sprint starts |
| S20 | Stripe edge cases | Test mode coverage of failure paths; live test in production with internal workspace |

### 5.4 Hiring milestones

If a third engineer joins, ideal onboarding sprints are S05 (after foundations stable) or S09 (after ingestion stable). They take a smaller slice in their first sprint (~15 SP) and ramp.

### 5.5 Solo-engineer fallback

If staffing drops to 1 engineer mid-project, expect roughly **2× wall-clock**. Re-plan with the backend lead. Prioritize the critical path (Phases 0→7) over side paths.

---

## 6. Definition of Sprint Done

A sprint is considered done when **all** of the following are true:

- [ ] All committed stories meet the Definition of Done (Backend Plan §25).
- [ ] CI on `main` is green for all sprint-merged work.
- [ ] The sprint's demo runs end-to-end without rehearsal hacks.
- [ ] Consent matrix tests pass 100% (release-blocking from S03 onward).
- [ ] Any new error codes are added to the shared catalogue.
- [ ] OpenAPI spec is updated for any endpoint change.
- [ ] ADR(s) written for any non-trivial decisions made in the sprint.
- [ ] Operational dashboards include the sprint's new workloads (where applicable).
- [ ] Retro action items are recorded with owners and dates.
- [ ] The next sprint's backlog is groomed and estimated.

---

## 7. Sprint Cadence Calendar (Indicative)

Assuming a Monday start, the calendar across 22 sprints is roughly 44 calendar weeks. With buffer sprints (S23/S24), call it **~50 weeks**, or just under a year, to launch-quality v1.

| Week | Sprint | Focus |
|---|---|---|
| 1–2 | S01 | Bootstrap |
| 3–4 | S02 | Auth & RBAC |
| 5–6 | S03 | Consent Guard & Audit |
| 7–8 | S04 | Workspace & Onboarding I |
| 9–10 | S05 | Onboarding II + Git OAuth |
| 11–12 | S06 | Webhooks & Ingestion Skeleton |
| 13–14 | S07 | Normalization & Classification |
| 15–16 | S08 | Backfill & Sync Health |
| 17–18 | S09 | Metrics Aggregates |
| 19–20 | S10 | Commit Context Score |
| 21–22 | S11 | AI Layer & Insights |
| 23–24 | S12 | AI Narratives & NL Query |
| 25–26 | S13 | Daily Reports |
| 27–28 | S14 | Weekly Reports + Dashboards I |
| 29–30 | S15 | Dashboards II + Anomalies I |
| 31–32 | S16 | Anomalies II + Notifications |
| 33–34 | S17 | Developer Personal View |
| 35–36 | S18 | Settings & Admin |
| 37–38 | S19 | Billing I |
| 39–40 | S20 | Billing II + Exports |
| 41–42 | S21 | Security Hardening + GDPR |
| 43–44 | S22 | Team Health + Launch Prep |
| 45–46 | S23 | Buffer / Beta feedback (if needed) |
| 47–48 | S24 | Buffer / Launch contingency (if needed) |

Add public holidays per team timezone; expect 1–2 weeks of slippage per quarter for holidays + on-call interrupts.

---

## 8. Recommended Operating Cadence

Beyond the sprints themselves:

- **Quarterly:** Roadmap review with product. Re-validate priorities against PRD evolution.
- **Monthly:** Engineering retro across sprints — what patterns are showing up?
- **Weekly:** Dependencies & blockers review (lead with each engineer).
- **Daily:** Async standup (3 lines: yesterday, today, blockers).
- **On every PR touching individual data:** Reviewer confirms consent matrix extension before approving.

---

*End of Backend Sprint Plan — DevPulse v1.0*
