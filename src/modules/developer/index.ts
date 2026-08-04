/**
 * developer module — public surface (Rules §7.4).
 *
 * Module 9 — Developer Personal View (PRD §9).
 * All /me/* endpoints live here.  Data is keyed on the authenticated user's
 * own membership; no cross-developer access is possible by design.
 */

export { PersonalDashboardController } from './personal-dashboard.controller.js';
export { PersonalDashboardService }    from './personal-dashboard.service.js';
export { PersonalDashboardRepository } from './personal-dashboard.repository.js';
export type {
  PersonalDashboardResponse,
  DashboardRange,
  SummaryCards,
  CommitContextScoreDetail,
  PrActivitySummary,
  CommitIntentBreakdown,
  DayActivity,
} from './personal-dashboard.schemas.js';
