# DevPulse folder assessment

Assessment date: 2026-11-19

## Summary

DevPulse is a sizeable TypeScript/Express backend codebase, but it is not yet
an end-to-end product that can be considered fully working. It has many
implemented backend modules and a broad unit-test suite, while the development
server now mounts the MVP project, member, invitation, consent, and anonymous
team dashboard routes alongside auth and workspace administration. Redis and
the workspace hard-delete worker are part of local startup; broader workers
and external integration credentials are not.

The follow-up implementation and checks found:

- `npm run typecheck`: passes with no TypeScript diagnostics.
- `npm test`: all 61 test files and 1,380 tests pass, including focused
  shared-guard, consent-scope, and mounted pseudonymisation tests.
- The GitHub Actions workflow runs type-checking, unit tests, all migrations
  against a fresh PostgreSQL 16 service, and an authenticated API smoke flow.
- The GDPR and environment-config test files also pass in targeted runs.
- The expanded API smoke flow passed against isolated disposable PostgreSQL
  16 and Redis 7 containers after applying all 80 migrations. It exercised
  invitation creation/acceptance, developer-only consent updates, project
  routes, pseudonymisation, and team dashboards. The existing stopped
  development database container and its volume were not used.
- The local verification shell used Node.js 20.16.0, below the declared
  22.12+ minimum; rerun the checks on a supported Node.js version for runtime
  parity. CI is configured to use Node.js 22.12.
- Node.js support is declared as 22.12+, 24.x, and 26.x. `.env.example` is a
  safe placeholder template tracked in commit `1084a52`.
- No production build or lint script is defined in `package.json`.

The inventory below excludes dependencies under `node_modules` and does not
inspect or reproduce the contents of `.env.local`.

## Folder inventory

- 35 backend module folders and 369 TypeScript files under `src/`.
- 61 Vitest test files under `tests/`.
- 80 paired up/down database migrations and 312 SQL query files.
- Product and engineering specifications, a 1.2 MB OpenAPI document, and
  development instructions are present.
- No frontend application or deployment configuration is present at the
  repository root.

## What currently works, and what is not verified

### Verified by this assessment

- `npm test`: 61 test files passed; 1,380 tests passed.
- `npm run typecheck`: passes with no diagnostics.
- The GDPR deletion rate-limit test and startup environment-validation tests
  pass in targeted runs.
- The GitHub Actions workflow is configured for tests, type-checking, fresh
  PostgreSQL migrations, and an authenticated API smoke flow.
- Docker Compose parses successfully.
- The source contains a development Express app and a PostgreSQL migration
  runner.
- The app mounts auth, workspace administration, project lifecycle and
  assignment routes (except scheduled hard deletion), member/invitation
  administration, developer self-service consent, consent administration,
  and anonymous team KPI/today-pulse routes.

### Known limitations and unverified behavior

- `src/app.ts` mounts the selected MVP modules; many other backend modules are
  still unreachable through the local HTTP server.
- `/health` is liveness-only; `/ready` checks PostgreSQL, Redis, and the
  workspace worker, but does not check migration status or all workers.
- Google SSO routes intentionally return `501 NOT_IMPLEMENTED`.
- Only the workspace hard-delete BullMQ worker is started. Project deletion,
  exports, ingestion/backfills, and other queue workers remain unavailable.
- Some modules need external service credentials and real storage/queue
  implementations before their full flows can be exercised.
- The expanded API smoke passed against disposable services. The GitHub
  Actions workflow still needs a fresh run on GitHub.
- OpenAPI now identifies the mounted MVP scope; its remaining operations are
  contract-only, not live routes.
- `docs/pseudonymisation-coverage.md` marks multiple output surfaces as
  pending and refers to a cross-cutting test file that is not present in the
  listed test suite.
- `.env.example` is tracked and contains placeholders only; replace the
  `DATABASE_URL` placeholder in `.env.local` with the local Compose URL before
  running the app.

## How to run locally on Windows

### 1. Prerequisites

- Node.js 22.12 or newer on supported LTS lines (22.x, 24.x, or 26.x) and npm.
- Docker Desktop running with its Linux container engine enabled.
- Port `45432` available for the development PostgreSQL container and port
  `3000` available for the API.

### 2. Install dependencies and prepare local configuration

Run in PowerShell:

```powershell
Set-Location X:\DevPulse
npm install

if (-not (Test-Path .env.local)) {
  Copy-Item .env.example .env.local
}
```

`.env.local` already exists in this workspace. Do not overwrite an existing
local env file; check it locally and keep credentials private. For the basic
auth workflow, set `DATABASE_URL` to the local Compose database, normally
`postgres://devpulse:devpulse@localhost:45432/devpulse_dev`. The optional
GitHub, Stripe, and other integration credentials are not needed for the
basic auth smoke test.

### 3. Start and migrate PostgreSQL

```powershell
docker info
npm run db:up
docker compose -f docker-compose.dev.yml ps
npm run db:migrate
```

Wait until the `postgres` service reports healthy before running migrations.
The migration command should end with `Done — 80 migration(s) checked.` An
error at this stage means the API should not be treated as ready.

### 4. Start the API

Open a second PowerShell terminal:

```powershell
Set-Location X:\DevPulse
npm run dev
```

Keep this terminal open. `tsx watch` should log that the dev server is
listening on `http://localhost:3000`.

### 5. Smoke-test the mounted API

In another PowerShell terminal:

```powershell
Invoke-RestMethod http://localhost:3000/health

$email = "devpulse-$([guid]::NewGuid().ToString('N'))@example.test"
$session = New-Object Microsoft.PowerShell.Commands.WebRequestSession
$body = @{
  email = $email
  full_name = "Dev User"
  password = "Secur3!Passw0rd"
} | ConvertTo-Json

Invoke-RestMethod `
  -Uri http://localhost:3000/api/v1/auth/register `
  -Method Post `
  -ContentType "application/json" `
  -Body $body `
  -WebSession $session

Invoke-RestMethod `
  -Uri http://localhost:3000/api/v1/auth/me `
  -Method Get `
  -WebSession $session
```

Expected results: health and readiness succeed; registration and `/auth/me`
work; and `npm run test:integration` verifies workspace/project access,
invitation acceptance, developer-only consent updates, pseudonymised responses,
and the anonymous team dashboard. Use a fresh email each time. The smoke flow
requires reachable PostgreSQL and Redis; it has passed against isolated
disposable services.

### 6. Run automated checks

```powershell
npm test
npm run typecheck
```

The test suite and type-check pass under Node.js 22.12.0. The earlier Node.js
20.16.0 runtime was below the declared minimum and is not used for verification.
There is no configured `npm run build` or lint script yet.

### 7. Stop the local database

```powershell
npm run db:down
```

This keeps the named database volume. To permanently delete the local
development database and all its data, use
`docker compose -f docker-compose.dev.yml down -v` only when that reset is
intended.

## Missing-items checklist

### Development baseline

- [x] Fix TypeScript diagnostics; `npm run typecheck` passes.
- [x] Make the GDPR deletion rate-limit test wall-clock independent; all 1,380
      tests pass under Node.js 22.12.0.
- [x] Add CI checks for type-checking, unit tests, migrations, and an
      authenticated PostgreSQL-backed API smoke flow.
- [x] Track `.env.example` with placeholders only (commit `1084a52`).
- [x] Validate runtime configuration at startup and document Node.js support.
- [x] Apply all 80 migrations and pass the expanded API smoke against isolated
      PostgreSQL 16 and Redis 7 locally. The API smoke passed authentication,
      workspace/project access, invitation acceptance, consent updates,
      pseudonymisation, and the anonymous team dashboard.

### Required to expose the broader backend

- [x] Wire the selected MVP project, member, invitation, consent, and
      anonymous team dashboard routes into `src/app.ts`; other modules remain
      unavailable.
- [x] Implement and register shared authentication, active-workspace
      authorization, and admin-role guards consistently on the mounted
      routers. Other module routers still need these guards when enabled.
- [ ] Add Redis locally and start/monitor all required BullMQ workers. Redis,
      readiness checks, and the workspace hard-delete worker are wired; other
      queues and workers are not.
- [x] Provide documented local workspace storage and a local invitation
      outbox adapter. Exports, GDPR archives, and share images still need
      storage implementations.
- [ ] Configure and test external integrations (such as GitHub, Stripe, and
      Anthropic) with development credentials stored only in local env files.
- [x] Clearly mark Google SSO unavailable; current routes return `501`.
- [x] Identify the mounted MVP scope in OpenAPI; remaining operations are
      contract-only unless added to the runtime bootstrap.
- [x] Update the pseudonymisation coverage document to distinguish implemented,
      incomplete, unverified, and non-applicable surfaces. Pending code/tests
      remain an explicit release blocker there.

### Production readiness and product scope

- [x] Decide whether a frontend is in scope. The frontend is now in scope; a
      frontend application will be developed separately. The API guide is
      [docs/frontend-api.md](docs/frontend-api.md).
- [ ] Add a production entry point/build and deployment configuration, with
      secret management, health/readiness probes, and graceful shutdown.
- [ ] Add lint/format scripts and an automated production-build check.
- [x] Add operational logging/metrics and checks for database, queue, and
      workspace-worker health. Pino logging and Prometheus metrics are wired;
      `/health` and `/ready` cover liveness and MVP worker dependencies.
- [ ] Document backup/restore, migration rollback, and incident/recovery
      procedures.

## Suggested next steps

1. Run the configured GitHub Actions workflow for CI confirmation.
2. Wire the remaining modules and required workers/adapters as their safe
   contracts and integration credentials become available.
3. Finish pseudonymisation on pending dashboard, notification, export, and
   snapshot surfaces before exposing those routes.
