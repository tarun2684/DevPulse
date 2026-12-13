# Running DevPulse locally

This is the dev-only bootstrap for actually running the app and hitting real
HTTP endpoints. It is separate from the automated test suite (`npm test`),
which runs entirely against in-memory fakes and needs none of this.

Everything here is isolated from your machine: Postgres and Redis run in
disposable Docker containers on non-default ports, and local configuration
lives in `.env.local` (gitignored).

## Prerequisites

- Node.js 22.12 or newer supported LTS (22.x, 24.x, or 26.x) and npm.
- Docker Desktop running.
- Node dependencies installed: `npm install`.

The app and migration runner require `DATABASE_URL` to be a valid PostgreSQL
connection URL. The app also requires Redis at `REDIS_URL` (defaults to
`redis://localhost:46379/0`). `PORT` defaults to `3000`, `NODE_ENV` defaults
to `development`, `DEVPULSE_APP_URL` defaults to the local app URL, and
`TRUSTED_PROXY_HOPS` defaults to `0`. Invalid values fail startup with a
specific configuration error.

## First-time setup

```
Copy-Item .env.example .env.local  # PowerShell; only if .env.local does not already exist
npm run db:up        # starts Postgres and Redis in Docker
npm run db:migrate    # applies db/migrations/*.up.sql
npm run dev            # starts the server on http://localhost:3000
```

`npm run dev` uses `tsx watch`, so it restarts automatically on file changes.
For a separately hosted frontend, set `CORS_ALLOWED_ORIGINS` in `.env.local`
to its origin, for example `CORS_ALLOWED_ORIGINS=http://localhost:5173`.

## Trying it out

```
curl http://localhost:3000/health

curl -c cookies.txt -X POST http://localhost:3000/api/v1/auth/register \
  -H "Content-Type: application/json" \
  -d '{"email":"you@example.com","full_name":"Your Name","password":"Secur3!Passw0rd"}'

curl -b cookies.txt http://localhost:3000/api/v1/auth/me
```

The register/login response also returns `session_token` directly (for
non-cookie clients, e.g. Postman) — send it as `Authorization: Bearer <token>`.

## What's wired up

The development app mounts:

- Auth and workspace create/list/get/update/feature-flag routes.
- Workspace-scoped project create/list/detail/update/archive/restore, project
  member and repository assignments. Scheduled project deletion is not
  mounted because its hard-delete worker is not available.
- Workspace member list/detail/role/admin-note/removal, reinvite, admin
  transfer, leave, and Git identity routes.
- Consent-state list, invitation resend, consent audit, and developer
  self-service consent read/update routes. No admin consent override is
  exposed.
- Workspace invitation create/list/revoke/resend and public acceptance
  routes. The accepted developer sets their own initial consent choices.
- Anonymous team KPI and today's-pulse dashboard routes. The local bootstrap
  uses the deterministic mock LLM provider; it does not call Anthropic.

Every mounted workspace route requires an authenticated active member, and
administrative operations additionally require the admin role. Google SSO
remains unavailable: both routes return `501`.

The `workspaces` BullMQ worker processes the scheduled hard-delete job. The
`/health` endpoint is liveness-only; `/ready` checks PostgreSQL, Redis, and
that worker. Workspace file storage uses `.dev-storage` and is served from
`/local-storage`; logo upload routes are not mounted. Invitation emails are
written as JSON messages to the gitignored `.dev-mail` local outbox; these
files contain raw one-time tokens and must be kept local and removed securely
when no longer needed. No external email is sent.

## What's NOT wired up (by design, for this first pass)

- **Other module routers and workers** — project hard deletion, exports,
  ingestion/backfills, individual/project/leaderboard dashboards,
  integrations, reports, and remaining modules are not mounted or running.
  Do not rely on their OpenAPI operations as live endpoints.
- **Object storage outside local workspace files** — exports, GDPR archives,
  and share images still need a configured adapter.
- **External integrations** — GitHub, Stripe, and Anthropic credentials are
  placeholders in `.env.local` and are not injected into live integration
  routes by this bootstrap. Obtain development credentials and keep them only
  in `.env.local`; never commit them.

## Resetting / tearing down

```
npm run db:down          # stops and removes the container, keeps the volume
docker compose -f docker-compose.dev.yml down -v   # also removes the volume (full reset)
```

## CI verification

The GitHub Actions workflow runs the type-check and unit suite, applies every
migration to a fresh PostgreSQL 16 service, then starts the app and exercises
registration, workspace/project APIs, local invitation acceptance,
developer-only consent updates, pseudonymised responses, and the team
dashboard. Run `npm run typecheck` and `npm test` locally for the fast checks;
migration and API smoke steps require reachable PostgreSQL and Redis services.

## Notes on migrations

Reviewing the migration set for clean-database execution surfaced a handful of
pre-existing bugs in the `.sql` files themselves —
unescaped apostrophes breaking string literals, a couple of prompt-seed
migrations targeting `system_prompt`/`user_prompt_template` columns that
don't exist (the real `prompt_templates` table only has `body`), and one
migration mixing escape-string (`E'...'`) and plain string literals in a way
Postgres doesn't support for concatenation. All fixed in place in
`db/migrations/`. The migration runner (`scripts/migrate.ts`) also had to
special-case `CREATE INDEX CONCURRENTLY` (migration `0060`), which can't run
inside a transaction block and needs each statement sent individually.
