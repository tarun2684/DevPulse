# DevPulse — Pseudonymisation Coverage Audit

**PRD reference:** §14.6 — Privacy and Compliance  
**Backend Rules reference:** §4.10.3  
**Flag:** `workspace_flags.pseudonymise_names` (boolean, default `false`)

When this flag is `true`, **every output surface** that displays a developer's
real name must replace it with a deterministic pseudonym derived from the
membership ID (e.g. `member_a8f3c1`).

This is a source-level status audit. “Implemented” means the current service
or controller applies a projection; it does not mean the endpoint is mounted
or has an end-to-end HTTP test. The planned cross-cutting
`tests/gdpr/pseudonymisation.test.ts` suite does not currently exist.

---

## Coverage Matrix

| # | Surface | Current source status | Test / runtime status |
|---|---------|-----------------------|-----------------------|
| 1 | Manager daily digest, per-member payload | Implemented at report-detail serialization in `reports.service.ts` | Module-level coverage only; reports routes are not mounted |
| 2 | Report delivery summary, recipient name | Implemented at report-detail serialization in `reports.service.ts` | No cross-cutting HTTP test; reports routes are not mounted |
| 3 | Manager weekly summary, top contributor | Implemented in `manager-weekly-summary.service.ts` | Module-level tests; reports routes are not mounted |
| 4 | Manager weekly summary, most improved | Implemented in `manager-weekly-summary.service.ts` | Module-level tests; reports routes are not mounted |
| 5 | Weekly digest member labels | Implemented in `weekly-digest.service.ts` | Consent/unit tests exist; reports routes are not mounted |
| 6 | Weekly digest collaboration labels | Implemented in `weekly-digest.service.ts` | No cross-cutting HTTP test; reports routes are not mounted |
| 7 | Weekly digest kudos labels | Implemented in `weekly-digest.service.ts` | No cross-cutting HTTP test; reports routes are not mounted |
| 8 | Individual KPI dashboard | No workspace pseudonym flag projection found | **Pending**; individual dashboard route is not mounted |
| 9 | Comparative dashboard labels | No workspace pseudonym flag projection found | **Pending**; dashboard routes are not mounted |
| 10 | Leaderboard labels | No workspace pseudonym flag projection found | **Pending**; dashboard routes are not mounted |
| 11 | Anomaly listing subject identity | Response uses subject IDs, not display names; workspace pseudonym flag is not applied to IDs | Name pseudonymisation is N/A today; identity-redaction policy still needs review |
| 12 | Anomaly notification names | No central workspace-flag projection found; notification callers own payload projection | **Pending / unverified**; notifications are not mounted |
| 13 | Personal/team kudos names | `kudos.service.ts` returns giver/receiver display names without applying the workspace pseudonym flag | **Pending**; kudos routes are not mounted |
| 14 | Week-in-code share image | Workspace pseudonym flag is not applied by `week-in-code.service.ts` | **Pending**; route is not mounted |
| 15 | Notification actor/subject names | Service documents caller-side projection but does not enforce the workspace flag centrally | **Pending / unverified**; notifications are not mounted |
| 16 | Member-management list/detail names/email | Mounted controllers use `pseudonymiseName` and null email when `workspace_flags.pseudonymise_names` is true; linked Git usernames are omitted from member detail/list | Runtime mounted; controller test covers member-list redaction; integration smoke includes the member response |
| 17 | Project member list, name and email | Service nulls `full_name` and `email` when `workspace_flags.pseudonymise_names` is true | Route is mounted; service tests exist; full cross-cutting test remains absent |
| 18 | Metrics CSV export | Uses consent aggregation but exports raw membership IDs for consented rows; does not apply `pseudonymise_names` | **Incomplete**; exports worker is not running |
| 19 | PDF report export | Current renderer is a placeholder and only annotates output with the flag; no real report-name projection | **Not implemented**; exports worker is not running |
| 20 | Shareable snapshot frozen payload | No flag projection found in snapshot creation/materialization | **Pending**; snapshots are not mounted |
| 21 | Collaboration graph labels | Workspace flag forces pseudonyms; otherwise consent controls names | Unit tests exist; route is not mounted |
| 22 | Workload balance insight | Prompt inputs are aggregate-only and contain no individual names | Name projection is not applicable to current output |
| 23 | GDPR export of the requesting user's own profile | Self-data export | N/A |
| 24 | Workspace invitation responses | Mounted invitation controllers null email fields when `workspace_flags.pseudonymise_names` is true | Runtime mounted; controller test covers create response redaction; no invitation-specific integration assertion |

---

## Pseudonymisation Algorithm

Where a surface emits a developer label and `pseudonymise_names = true`, the
display name must be replaced with a stable pseudonym derived from the
membership ID:

```typescript
// Canonical pseudonymisation helper (src/shared/utils/pseudonymise.ts)
export function pseudonymiseName(membershipId: string): string {
  return `member_${membershipId.slice(0, 8)}`;
}
```

The first 8 characters of the UUID provide 32 bits of uniqueness — sufficient
to avoid collisions within a workspace of typical size while remaining opaque.

Email addresses are always omitted (replaced with `null`) when
`pseudonymise_names = true`.

---

## Implementation Rule

Every surface that reads a developer's `full_name` or `email` from the database
**MUST** pass the value through `pseudonymiseName()` / `null` before including
it in any API response, report payload, notification payload, or export file
when `pseudonymise_names = true` for the workspace.

This check MUST occur at the **serialisation layer** (service or controller),
never in SQL. The raw name is permitted in SQL queries for logging and internal
processing, but the API response projection always applies the flag.

---

## Pending surfaces (🔲) — Release gate

Rows marked **Pending** or **Incomplete** are not release-ready. The planned
HTTP suite should be added only after the relevant route and adapter are
mounted. Each test must make an authenticated request with the workspace flag
enabled and assert that real names and email addresses do not appear in the
serialized response.

```typescript
// Example only: use a real mounted endpoint and assert no real PII is present.
```

The integration smoke covers the mounted member and consent-state responses
with pseudonymisation enabled, and a controller test covers member-list
redaction. There is still no dedicated cross-cutting request suite; pending
surfaces must be tested when their routes and adapters are enabled. The
mounted team KPI endpoints return anonymous aggregates only and do not expose
developer labels.

---

*Last updated: 2026-11-19*
*Owner: Backend Lead (PRD §14.6, Rules §4.10.3)*
