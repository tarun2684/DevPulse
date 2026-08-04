# Running DevPulse locally

This is the dev-only bootstrap for actually running the app and hitting real
HTTP endpoints. It is separate from the automated test suite (`npm test`),
which runs entirely against in-memory fakes and needs none of this.

Everything here is isolated from your machine: Postgres runs in a disposable
Docker container on a non-default port, and all config lives in `.env.local`
(gitignored).

## Prerequisites

- Docker Desktop running.
- Node dependencies installed: `npm install`.

## First-time setup

```
cp .env.example .env.local
npm run db:up        # starts Postgres in Docker (devpulse-dev-postgres, port 45432)
npm run db:migrate    # applies db/migrations/*.up.sql
npm run dev            # starts the server on http://localhost:3000
```

`npm run dev` uses `tsx watch`, so it restarts automatically on file changes.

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

Only the **auth** module is mounted so far: `/api/v1/auth/register`,
`/api/v1/auth/login`, `/api/v1/auth/logout`, `/api/v1/auth/me`,
`/api/v1/users/me` (PATCH), `/api/v1/users/me/password` (PATCH). Google SSO
routes return `501 NOT_IMPLEMENTED` stubs (matches current source).

Every other module (workspaces, dashboard, billing, ...) already has a real
service/repository/controller — wiring one in is mechanical:

1. In `src/app.ts`, construct its repositories with `db` (the shared
   `DatabaseClient`), following the module's existing constructor signature.
2. Construct the service with its repositories + `withTransaction` (check the
   constructor for anything else it needs — e.g. `workspaces.service.ts`
   additionally needs a `Queue` and a `StorageService`, which don't have real
   implementations yet; you can pass a no-op stub if you only need to
   exercise routes that don't touch them).
3. Mount the controller's exported handler functions on an Express `Router`,
   wrapped in `asyncRoute(...)` (see `auth.controller.ts`'s wiring in
   `app.ts` for the pattern) and binding `service` as the extra argument.
4. Add `authGuard` (or your own guard) to routes that need `req.user`.

## What's NOT wired up (by design, for this first pass)

- **BullMQ workers / Redis** — nothing here starts a worker or needs Redis.
  Endpoints that enqueue jobs (e.g. exports, backfills) will accept the
  request but nothing will process the job. Not implemented yet.
- **Real secrets** (GitHub, Stripe, Anthropic) — `EnvSecretsVault` is an
  in-memory, dev-only vault. Endpoints touching those integrations need you
  to seed real dev credentials yourself (see `.env.example` for
  `GITHUB_DEV_TOKEN` / `STRIPE_KEY` placeholders) — without them, those
  specific flows won't work.
- **Most modules' routers** — only auth is mounted; see above for how to add
  more.

## Resetting / tearing down

```
npm run db:down          # stops and removes the container, keeps the volume
docker compose -f docker-compose.dev.yml down -v   # also removes the volume (full reset)
```

## Notes on migrations

Running the migrations for real (this had apparently never been done before)
surfaced a handful of pre-existing bugs in the `.sql` files themselves —
unescaped apostrophes breaking string literals, a couple of prompt-seed
migrations targeting `system_prompt`/`user_prompt_template` columns that
don't exist (the real `prompt_templates` table only has `body`), and one
migration mixing escape-string (`E'...'`) and plain string literals in a way
Postgres doesn't support for concatenation. All fixed in place in
`db/migrations/`. The migration runner (`scripts/migrate.ts`) also had to
special-case `CREATE INDEX CONCURRENTLY` (migration `0060`), which can't run
inside a transaction block and needs each statement sent individually.
