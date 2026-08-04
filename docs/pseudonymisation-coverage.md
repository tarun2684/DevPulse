# DevPulse — Pseudonymisation Coverage Audit

**PRD reference:** §14.6 — Privacy and Compliance  
**Backend Rules reference:** §4.10.3  
**Flag:** `workspace_flags.pseudonymise_names` (boolean, default `false`)

When this flag is `true`, **every output surface** that displays a developer's
real name must replace it with a deterministic pseudonym derived from the
membership ID (e.g. `member_a8f3c1`).

This document lists every surface, its implementation location, and the
release-blocking test that verifies compliance.

---

## Coverage Matrix

| # | Surface | File | Pseudonymised? | Test |
|---|---------|------|----------------|------|
| 1 | Module 5 — Manager Daily Digest (per_member section) | `src/modules/reports/reports.service.ts` | ✅ | `tests/gdpr/pseudonymisation.test.ts` pm-01 |
| 2 | Module 5 — Report delivery summary (recipientName) | `src/modules/reports/reports.service.ts:802` | ✅ | pm-02 |
| 3 | Module 6 — Manager Weekly Summary (top_contributor) | `src/modules/reports/manager-weekly-summary.service.ts:267` | ✅ | pm-03 |
| 4 | Module 6 — Manager Weekly Summary (most_improved) | `src/modules/reports/manager-weekly-summary.service.ts:318` | ✅ | pm-04 |
| 5 | Module 6 — Team Heartbeat Summary (member labels) | `src/modules/reports/weekly-digest.service.ts:820` | ✅ | pm-05 |
| 6 | Module 6 — Collaboration graph edges (reviewer/reviewee) | `src/modules/reports/weekly-digest.service.ts:1016` | ✅ | pm-06 |
| 7 | Module 6 — Kudos summary (giver/receiver labels) | `src/modules/reports/weekly-digest.service.ts:1040` | ✅ | pm-07 |
| 8 | Module 7 — Individual KPI dashboard (member name) | `src/modules/dashboard/dashboard.service.ts` | 🔲 **PENDING** | pm-08 |
| 9 | Module 7 — Comparative view (developer labels) | `src/modules/dashboard/dashboard.service.ts` | 🔲 **PENDING** | pm-09 |
| 10 | Module 7 — Leaderboard (badge labels) | `src/modules/dashboard/dashboard.service.ts` | 🔲 **PENDING** | pm-10 |
| 11 | Module 8 — Anomaly listings (named developer flag) | `src/modules/anomaly/anomaly.service.ts` | 🔲 **PENDING** | pm-11 |
| 12 | Module 8 — Anomaly notifications (payload names) | `src/modules/notifications/notifications.service.ts` | 🔲 **PENDING** | pm-12 |
| 13 | Module 9 — Kudos (giver/target names in personal view) | `src/modules/developer/developer.service.ts` | 🔲 **PENDING** | pm-13 |
| 14 | Module 9 — Week-in-code share image (name visible) | `src/modules/week-in-code/week-in-code.service.ts` | 🔲 **PENDING** | pm-14 |
| 15 | Module 10 — Notification payloads (actor/subject names) | `src/modules/notifications/notifications.service.ts` | 🔲 **PENDING** | pm-15 |
| 16 | Module 11 — Member list (full_name, email in admin view) | `src/modules/invitations/invitations.controller.ts:366` | ✅ | pm-16 |
| 17 | Module 11 — Project member list (full_name, email) | `src/modules/projects/projects.service.ts:441` | ✅ | pm-17 |
| 18 | Module 13 — CSV exports (developer column) | `src/modules/exports/exports.worker.ts:154` | ✅ | pm-18 |
| 19 | Module 13 — PDF reports (section names) | `src/modules/exports/exports.worker.ts:160` | ✅ | pm-19 |
| 20 | Module 13 — Shareable snapshots (frozen payload names) | `src/modules/snapshots/snapshots.service.ts` | 🔲 **PENDING** | pm-20 |
| 21 | Module 15 — Collaboration graph (reviewer/reviewee) | `src/modules/teamhealth/collaboration-graph.service.ts` | 🔲 **PENDING** | pm-21 |
| 22 | Module 15 — Workload balance insights (member labels) | `src/modules/teamhealth/workload-balance.service.ts` | 🔲 **PENDING** | pm-22 |
| 23 | GDPR Export ZIP (user_profile.json) | `src/workers/gdpr/gdpr-export.worker.ts` | N/A (self-data) | — |

---

## Pseudonymisation Algorithm

When `pseudonymise_names = true`, a developer's display name MUST be replaced
with a stable pseudonym derived deterministically from their membership ID:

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

Surfaces marked **PENDING** above must be implemented and covered by
`tests/gdpr/pseudonymisation.test.ts` before the Module 14.6 release.

The test for each pending surface follows this pattern:

```typescript
it('pm-08 individual KPI dashboard: real name hidden when pseudonymise=true', async () => {
  // Arrange: workspace with pseudonymise_names=true
  // Act: call the dashboard endpoint for a consented developer
  // Assert: response.data.fullName matches /^member_[0-9a-f]{8}$/
  //          and does NOT contain the developer's real name
});
```

No surface may be considered complete until its `pm-XX` test is green.

---

## Verified surfaces

Surfaces marked ✅ are implemented and covered by existing tests in the
respective module's test suite. The cross-cutting pseudonymisation test suite
in `tests/gdpr/pseudonymisation.test.ts` adds a **sample-request test** for
each — issuing a real HTTP request with `pseudonymise_names=true` and asserting
that no real name appears in the response body.

---

*Last updated: 2026-07-13*  
*Owner: Backend Lead (PRD §14.6, Rules §4.10.3)*
