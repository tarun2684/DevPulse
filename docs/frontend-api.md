# DevPulse Frontend API Guide

This guide describes the API that is currently mounted by the local development
bootstrap. It is frontend-oriented; [openapi.yaml](../openapi.yaml) remains the
complete OpenAPI contract.

## Server and authentication

- Base URL: `http://localhost:3000/api/v1`
- Health: `GET http://localhost:3000/health`
- Readiness: `GET http://localhost:3000/ready`
- JSON request/response format
- UUID values are strings
- ISO 8601 timestamps include timezone; ISO dates use `YYYY-MM-DD`

The API supports two session mechanisms:

1. Browser cookie: `devpulse_session`, set as an HttpOnly cookie after register,
   login, or invitation acceptance.
2. Bearer token: use `Authorization: Bearer <session_token>` for a native or API
   client.

For browser development, use `credentials: "include"` if the frontend and API
are on different origins. Add the frontend origin to `CORS_ALLOWED_ORIGINS`:

```dotenv
CORS_ALLOWED_ORIGINS=http://localhost:5173
```

Multiple origins may be comma-separated. The API does not allow wildcard CORS.
Same-origin frontend/API hosting requires no CORS configuration.

The login and registration responses include `session_token`. Do not persist
that token in local storage when using a browser cookie. An application for
mobile or non-browser clients may store the returned token securely and send it
as a Bearer authorization header.

Send `X-Correlation-ID` with requests when tracing is needed. Echoing a stable
correlation ID allows support and logs to identify a request; error responses
also return it.

## Standard response envelopes

Successful list responses normally use:

```json
{
  "items": [],
  "nextCursor": null
}
```

Keyset pagination returns `nextCursor`. Repeat the original filters and append:

```text
?cursor=<nextCursor>&page_size=50
```

`nextCursor` can be `null` at the end of the list. Member and consent endpoints
instead use `limit` rather than `page_size`.

Errors use:

```json
{
  "error": {
    "code": "NOT_FOUND",
    "message": "Resource not found.",
    "details": {},
    "correlationId": "unknown"
  }
}
```

Important frontend behaviors:

- `401 UNAUTHENTICATED` or `SESSION_EXPIRED`: clear local authenticated state
  and show login.
- `403 FORBIDDEN_ROLE`: hide or disable the action according to the role;
  treat the server response as authoritative.
- `403 CONSENT_SELF_ONLY` or `CONSENT_ADMIN_OVERRIDE_FORBIDDEN`: never attempt
  to edit another member's consent.
- `400 VALIDATION_ERROR`: show field and issue details.
- `409`, `410`, `429`: usually represent conflicts, expired resources, or limits
  and should display the server's `message`.

## Authentication and account

### Public password policy

```http
GET /auth/password-policy
```

Use this to render registration and password-change requirements. The current
rules require 8–128 characters, at least one uppercase letter, digit, and
special character.

### Register

```http
POST /auth/register
Content-Type: application/json
```

```json
{
  "email": "admin@acme.com",
  "full_name": "Alice Nguyen",
  "password": "Secur3!Pass",
  "role_label": "Engineering Manager",
  "remember_me": false
}
```

Returns `201` and:

```json
{
  "session_token": "opaque-session-token",
  "user": {
    "id": "uuid",
    "email": "admin@acme.com",
    "full_name": "Alice Nguyen",
    "role_label": "Engineering Manager",
    "notification_prefs": {
      "channels": ["email", "in_app"],
      "quiet_hours_enabled": false,
      "quiet_hours_start": null,
      "quiet_hours_end": null,
      "frequency": "immediate"
    },
    "has_password": true,
    "sso_provider": null,
    "totp_enabled": false,
    "created_at": "ISO timestamp",
    "updated_at": "ISO timestamp",
    "memberships": []
  }
}
```

### Login

```http
POST /auth/login
Content-Type: application/json
```

```json
{
  "email": "admin@acme.com",
  "password": "Secur3!Pass",
  "remember_me": true
}
```

Returns `200` with the same success shape as registration.

### Current session and profile

```http
GET /auth/me
GET /auth/me/sessions
POST /auth/logout
PATCH /users/me
PATCH /users/me/password
```

`GET /auth/me` returns the user, its active memberships, workspace roles, and
workspace metadata. This is the recommended route used after application boot
to decide whether to show login or workspace navigation.

`PATCH /users/me` accepts:

```json
{
  "full_name": "Alice Chen",
  "role_label": "Principal Engineer",
  "notification_prefs": {
    "channels": ["email"],
    "quiet_hours_enabled": false,
    "quiet_hours_start": null,
    "quiet_hours_end": null,
    "frequency": "batched"
  }
}
```

`role_label: null` clears the role label.

`PATCH /users/me/password` accepts:

```json
{
  "current_password": "Old!Pass1",
  "new_password": "New!Pass2"
}
```

`current_password` may be omitted for an SSO-only account that is setting a
password for the first time.

Logout returns `204`.

Google SSO is not available in the current runtime and returns `501
NOT_IMPLEMENTED`:

```text
GET /auth/sso/google/start
GET /auth/sso/google/callback
```

## Workspaces

### Create

```http
POST /workspaces
Authorization: Bearer <token>
Content-Type: application/json
```

```json
{
  "name": "Acme Engineering",
  "timezone": "Asia/Calcutta",
  "industry_tag": "fintech"
}
```

The creator automatically becomes the `admin`.

### List and get

```http
GET /workspaces
GET /workspaces/{workspaceId}
```

The list response is `{ "items": [...] }`. Workspace list items include
`membership_id` and `my_role`.

### Update

```http
PATCH /workspaces/{workspaceId}
```

The caller must be an admin. Optional fields include:

- `name`
- `timezone`
- `industry_tag`, nullable
- `retention_months`: integer 3–24
- `working_days`: array of weekday numbers `1`–`7`
- `daily_report_time`: `HH:MM`
- `weekly_digest_day`: integer `1`–`7`
- `report_channels`: `email` and/or `in_app`
- `weekend_skip`
- `pseudonymise`

At least one field is required.

### Workspace flags

```http
PATCH /workspaces/{workspaceId}/flags
```

```json
{
  "pseudonymiseNames": true,
  "leaderboardEnabled": false,
  "developerCardEnabled": true
}
```

All fields are optional, but at least one must be provided.

## Projects

Available routes:

```text
POST   /workspaces/{workspaceId}/projects
GET    /workspaces/{workspaceId}/projects
GET    /workspaces/{workspaceId}/projects/{projectId}
PATCH  /workspaces/{workspaceId}/projects/{projectId}
POST   /workspaces/{workspaceId}/projects/{projectId}/archive
POST   /workspaces/{workspaceId}/projects/{projectId}/restore
POST   /workspaces/{workspaceId}/projects/{projectId}/members
DELETE /workspaces/{workspaceId}/projects/{projectId}/members/{membershipId}
GET    /workspaces/{workspaceId}/projects/{projectId}/members
POST   /workspaces/{workspaceId}/projects/{projectId}/repositories
DELETE /workspaces/{workspaceId}/projects/{projectId}/repositories/{repositoryId}
GET    /workspaces/{workspaceId}/projects/{projectId}/repositories
```

Create/update bodies:

```json
{
  "name": "Payments API",
  "description": "Handles all payment flows"
}
```

Only `name` is required for creation. Name length is 1–100 characters and
description length is up to 500 characters.

Project list query parameters:

- `status`: `active`, `archived`, or `pending_delete`
- `cursor`
- `page_size`: 1–100, default 50

Add a member:

```json
{ "membership_id": "uuid" }
```

Add a repository:

```json
{ "repository_id": "uuid" }
```

Admin users may create, update, archive, restore, and assign members or
repositories. Admin and manager users may list and view projects and assignments.
Project hard deletion is not mounted yet.

## Invitations

Create one invitation or up to 100:

```http
POST /workspaces/{workspaceId}/invitations
Authorization: Bearer <token>
Content-Type: application/json
```

Single body:

```json
{
  "email": "developer@example.com",
  "role": "developer"
}
```

Bulk body:

```json
[
  { "email": "alice@example.com", "role": "developer" },
  { "email": "bob@example.com", "role": "manager" }
]
```

Bulk creation returns per-row results:

```json
{
  "results": [
    {
      "ok": true,
      "email": "alice@example.com",
      "data": {
        "id": "uuid",
        "status": "pending"
      }
    },
    {
      "ok": false,
      "email": "bob@example.com",
      "code": "INVITATION_CONFLICT",
      "message": "An active invitation or membership already exists for this email."
    }
  ]
}
```

Invitation routes:

```text
GET    /workspaces/{workspaceId}/invitations
DELETE /workspaces/{workspaceId}/invitations/{invitationId}
POST   /workspaces/{workspaceId}/invitations/{invitationId}/resend
POST   /invitations/{token}/accept
```

Accept an invitation:

```json
{
  "token": "raw-invitation-token-at-least-43-characters",
  "metrics_consent": true,
  "ai_narrative_consent": false,
  "full_name": "Alice Nguyen",
  "password": "Secur3!Pass"
}
```

`full_name` and `password` are required for a new account when no account already
exists for the invited email. Existing-account acceptance may omit them.

The acceptance response includes `session_token` and sets the browser cookie.

## Members

```text
GET    /workspaces/{workspaceId}/members
GET    /workspaces/{workspaceId}/memberships/{membershipId}
PATCH  /workspaces/{workspaceId}/memberships/{membershipId}
DELETE /workspaces/{workspaceId}/memberships/{membershipId}
POST   /workspaces/{workspaceId}/memberships/{membershipId}/reinvite
POST   /workspaces/{workspaceId}/transfer-admin
POST   /workspaces/{workspaceId}/memberships/{membershipId}/leave
GET    /workspaces/{workspaceId}/memberships/{membershipId}/leave
DELETE /workspaces/{workspaceId}/leave/{leaveId}
POST   /workspaces/{workspaceId}/memberships/{membershipId}/git-identities
GET    /workspaces/{workspaceId}/memberships/{membershipId}/git-identities
DELETE /workspaces/{workspaceId}/git-identities/{gitIdentityId}
```

Member list filters:

- `role`: `admin`, `manager`, or `developer`
- `status`: `invited`, `active`, or `removed`
- `consent_state`
- `hasLinkedIdentities`: `true` or `false`
- `cursor`
- `limit`: 1–100

Update a membership:

```json
{
  "role": "manager",
  "adminNotes": "Workspace operations lead"
}
```

Transfer admin:

```json
{
  "toMembershipId": "uuid",
  "newRole": "manager",
  "currentPassword": "Secur3!Pass"
}
```

Log leave:

```json
{
  "startDate": "2026-08-04",
  "endDate": "2026-08-08",
  "reason": "Annual leave"
}
```

Link a Git identity:

```json
{
  "platform": "github",
  "handle": "octocat"
}
```

The platform is `github` or `gitlab`.

## Consent

Consent is developer-controlled. A frontend must never offer an admin action
that changes another member's consent flags.

### Developer view/update

```text
GET   /workspaces/{workspaceId}/memberships/{membershipId}/consent
PATCH /workspaces/{workspaceId}/memberships/{membershipId}/consent
GET   /workspaces/{workspaceId}/memberships/{membershipId}/consent-audit
```

Pause tracking:

```json
{ "action": "pause" }
```

Resume tracking:

```json
{
  "action": "resume",
  "metrics_consent": true,
  "ai_narrative_consent": true
}
```

Update scopes:

```json
{
  "action": "update",
  "metrics_consent": true,
  "ai_narrative_consent": false
}
```

Consent states:

- `not_invited`
- `pending`
- `accepted_no_consent`
- `individual_consent`
- `paused`

### Admin consent management

Admins may view consent states and resend consent invitations, but may not
change consent decisions.

```text
GET  /workspaces/{workspaceId}/consent-states
POST /workspaces/{workspaceId}/memberships/{membershipId}/resend-consent-invitation
```

Consent list parameters:

- `state`
- `cursor`
- `limit`: 1–100

The consent resend limit is 3 times per UTC day per membership. The API returns
`429 CONSENT_RESEND_RATE_LIMITED` when exceeded.

## Team dashboard

Both routes require workspace `admin` or `manager` role.

### Team KPI rollup

```http
GET /workspaces/{workspaceId}/dashboard/team?from=2026-06-01&to=2026-06-18&project_id=<optional-uuid>
```

Rules:

- Dates use `YYYY-MM-DD`
- `from` must be less than or equal to `to`
- Range cannot exceed 365 days
- `project_id` is optional

The response includes anonymous team metrics; do not assume it contains
developer-level records.

### Today's Pulse

```http
GET /workspaces/{workspaceId}/dashboard/team/today-pulse
```

This returns today's workspace-level pulse using the workspace timezone.

## Operational endpoints

```http
GET /health
GET /ready
GET /metrics
```

`/health` is liveness-only:

```json
{ "status": "ok" }
```

`/ready` checks PostgreSQL, Redis, and the workspace worker:

```json
{
  "status": "ready",
  "checks": {
    "database": "up",
    "redis": "up",
    "worker": "up"
  }
}
```

For the frontend, use `/health` or `/ready` only for infrastructure or status
pages. Normal API authorization errors should be handled through `/auth/me`.

## Frontend route planning

A minimum frontend can be organized as:

1. Public
   - Login
   - Registration
   - Invitation acceptance
   - Password policy

2. Account
   - Profile
   - Password
   - Active sessions
   - Logout

3. Workspace
   - Workspace list and creation
   - Workspace settings
   - Workspace feature flags

4. Administration
   - Members
   - Member role and notes
   - Git identities
   - Leave
   - Admin transfer
   - Invitations

5. Privacy
   - Developer consent
   - Consent audit
   - Admin consent overview

6. Projects
   - Project list/detail
   - Project lifecycle
   - Members
   - Repositories

7. Dashboards
   - Team KPI range view
   - Today's Pulse

## Browser and role rules

- Store no secrets in frontend code.
- Use HttpOnly cookies where possible; do not read or copy `devpulse_session`.
- Hide admin and manager controls based on `my_role`, but always expect `403`
  because server-side authorization is authoritative.
- Treat member names and emails as potentially `null` or pseudonymized.
- Never represent team aggregate endpoints as individual developer data.
- A developer may read/update only their own consent through the consent route.
- Refresh `/auth/me` after login, invitation acceptance, workspace switching,
  logout, role changes, or membership removal.

## Routes not currently mounted

Do not build live UI flows for these routes yet:

- Scheduled/project hard deletion
- Google SSO
- Personal developer dashboard
- Project and leaderboard dashboards
- Reporting, exports, billing, integrations, or ingestion UI
- External GitHub, GitLab, Stripe, and Anthropic workflows

The full OpenAPI document may list contract operations that are not reachable
from the current runtime. Use [openapi.yaml](../openapi.yaml) plus the
`x-runtime-route-coverage.live` and `x-runtime-route-coverage.unavailable`
sections to distinguish live routes from contract-only routes.
