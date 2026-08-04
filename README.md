# DevPulse

DevPulse is a developer productivity and team-health platform: it ingests
Git/GitHub activity, normalizes and classifies it, and turns it into
dashboards, insights, reports, and notifications for teams and individual
developers.

## Stack

- Node.js (TypeScript, ESM) + Express
- PostgreSQL (raw SQL migrations, no ORM)
- BullMQ (Redis-backed background jobs)
- Vitest for tests

## Getting started

See [README.dev.md](README.dev.md) for the full local dev bootstrap
(Docker Postgres, env vars, running the server, trying the API).

Quick start:

```bash
npm install
cp .env.example .env.local
npm run db:up
npm run db:migrate
npm run dev
```

## Testing

```bash
npm test          # run once
npm run test:watch
npm run typecheck
```

## Project docs

- [DevPulse_Complete_Spec.md](DevPulse_Complete_Spec.md) — full product/technical spec
- [DevPulse_Backend_Plan.md](DevPulse_Backend_Plan.md) — backend implementation plan
- [DevPulse_Backend_Rules.md](DevPulse_Backend_Rules.md) — backend engineering rules/conventions
- [DevPulse_Sprint_Plan.md](DevPulse_Sprint_Plan.md) — sprint breakdown
- [DevPulse_How_To_Run_Sprint.md](DevPulse_How_To_Run_Sprint.md) — sprint workflow guide

## Environment variables

All configuration is via environment variables — see [.env.example](.env.example)
for the full list. Copy it to `.env.local` for local dev; that file is
gitignored and never committed.

## License

Proprietary — not licensed for external use.
