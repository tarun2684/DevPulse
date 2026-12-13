# DevPulse Web

The DevPulse frontend — a single-page app for engineering analytics with developer
consent built in. It consumes the DevPulse REST API documented in
[`docs/frontend-api.md`](../docs/frontend-api.md).

## Stack

- **React 18 + TypeScript + Vite** — fast dev server, type-safe.
- **React Router 6** — public auth routes + workspace-scoped routes.
- **TanStack Query 5** — server state, caching, and invalidation.
- **Zustand** — lightweight auth/session store.
- **Tailwind CSS 3** — the design system (semantic tokens, light + dark themes).
- **Recharts** — the team dashboard charts (loaded only on the dashboard route).

## Quick start

```powershell
cd web
npm install
npm run dev      # http://localhost:5173
```

The API is expected at `http://localhost:3000`. Vite proxies `/api`, `/health`,
and `/ready` to it, so the `devpulse_session` HttpOnly cookie stays on a single
origin (`localhost:5173`) and **no CORS configuration is required** during local
development.

To run the API alongside it (from the repo root):

```powershell
npm run db:up        # Postgres + Redis in Docker
npm run db:migrate    # apply migrations
npm run dev            # the API on http://localhost:3000
```

Then open `http://localhost:5173`, register an account, and create a workspace.

### Hosting the frontend separately from the API

If you serve this build from a different origin than the API (no proxy), add the
frontend origin to `CORS_ALLOWED_ORIGINS` in the backend `.env.local`:

```dotenv
CORS_ALLOWED_ORIGINS=http://localhost:5173
```

The API does not allow wildcard CORS.

## Scripts

| Script | Purpose |
| --- | --- |
| `npm run dev` | Vite dev server (proxied to the API) |
| `npm run build` | Type-check + production build to `dist/` |
| `npm run preview` | Preview the production build |
| `npm run typecheck` | `tsc` only |

## How it maps to the API

Routes follow the "Frontend route planning" section of the API guide:

- **Public** — `/login`, `/register`, `/accept` (invitation acceptance)
- **Account** — `/account/profile`, `/account/password`, `/account/sessions`
- **Workspaces** — `/workspaces`, `/workspaces/new`
- **Workspace-scoped** (`/w/:workspaceId/…`) — `dashboard`, `projects`,
  `projects/:projectId`, `members`, `invitations`, `consent` (admin overview),
  `privacy` (your own consent + leave), `settings`, `flags`

### Role-aware navigation

The sidebar adapts to your role in the active workspace (derived from
`/auth/me` memberships, so it renders with no extra fetch):

- **Admin** — everything (members, invitations, consent overview, settings, flags).
- **Manager** — dashboard, projects, read-only settings.
- **Developer** — your privacy & consent.

Controls are hidden by role, but the server is always treated as authoritative —
a `403` from any endpoint surfaces a graceful "access restricted" state.

### Privacy model

- A developer reads and updates **only their own** consent (`/privacy`), using
  their own membership id. Pause/resume and per-scope toggles call
  `PATCH /memberships/:id/consent`.
- Admins can view consent states and resend consent invitations from the consent
  overview, but the UI offers **no** action to change another member's consent
  (the API forbids it with `CONSENT_SELF_ONLY`).
- Team dashboards render only anonymous, workspace-level aggregates — never
  individual developer data.

## Resilience notes

A few documented endpoints aren't mounted in the local dev bootstrap; the UI
degrades gracefully instead of breaking:

- **Password policy** (`GET /auth/password-policy`) — fetched for registration
  and password-change validation, falling back to the documented defaults
  (8–128 chars, uppercase + digit + special) if the endpoint is unreachable.
- **Active sessions** (`GET /auth/me/sessions`) — the page attempts the endpoint
  and shows a clear "session management unavailable" state if it isn't mounted.

## Project structure

```
src/
  main.tsx, App.tsx, AppRouter.tsx     # entry, providers, routing
  types/api.ts                          # types mirroring the backend schemas
  lib/                                  # api-client, query-keys, format, theme, toast
  auth/                                 # auth store, boot gate, route guards, workspace context
  components/                            # UI primitives, layout shell, shared states
  features/                             # one folder per domain (auth, workspaces, account,
                                        #   dashboard, projects, members, invitations, consent)
```
