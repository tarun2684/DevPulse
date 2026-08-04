/**
 * workload-balance.repository.ts — Module 15.4 Workload Balance Insights.
 *
 * Reads the team-aggregate and project-aggregate inputs for the
 * workload_balance LLM prompt. All data returned is workspace-level aggregate;
 * no individual membership IDs, names, or developer-attributable rows appear
 * in the result (Rules §4.10.1 compute/read split; WorkloadBalanceService
 * ensures no individual data enters the LLM prompt).
 *
 * SQL: sql/teamhealth/select_workload_inputs_for_period.sql
 *      sql/teamhealth/select_workload_project_concentrations.sql
 *
 * Rules §5.1 — SQL in .sql files; no SQL strings in TypeScript.
 * Rules §7.8 — repository maps SQL rows to domain types; no business logic.
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, dirname } from 'node:path';
import type { Pool } from 'pg';
import type { WorkspaceId } from '../../shared/types/branded.js';

const __dir = dirname(fileURLToPath(import.meta.url));
const SQL_DIR = join(__dir, '../../../sql/teamhealth');

const SQL_TEAM_WEEKLY = readFileSync(
  join(SQL_DIR, 'select_workload_inputs_for_period.sql'), 'utf8',
);
const SQL_PROJECT_CONC = readFileSync(
  join(SQL_DIR, 'select_workload_project_concentrations.sql'), 'utf8',
);

// ---------------------------------------------------------------------------
// Row types (SQL → TypeScript)
// ---------------------------------------------------------------------------

export interface WorkloadWeeklyRow {
  period_start:              string;  // 'YYYY-MM-DD'
  total_commits:             number;
  active_members_count:      number;
  inactive_members_count:    number;
  bus_factor:                number | null;
  collaboration_density:     number | null;
  avg_pr_cycle_time_seconds: number | null;
  pr_merge_rate:             number | null;
}

export interface WorkloadProjectRow {
  project_id:         string;
  project_name:       string;
  concentration_index: number;
  period_start:       string;
}

export interface WorkloadInputs {
  weeklyAggregates:    WorkloadWeeklyRow[];
  projectConcentrations: WorkloadProjectRow[];
}

// ---------------------------------------------------------------------------
// Repository
// ---------------------------------------------------------------------------

export class WorkloadBalanceRepository {
  constructor(private readonly pool: Pool) {}

  /**
   * Returns the 4-week team-aggregate window and per-project concentration
   * indices needed by WorkloadBalanceService.
   *
   * `periodEnd` is the Monday of the current (just-completed) week, i.e.
   * the worker's `periodStart` value.
   *
   * @example
   * const inputs = await repo.findWorkloadInputs(wsId, '2026-07-14');
   */
  async findWorkloadInputs(
    workspaceId: WorkspaceId,
    periodEnd:   string,
  ): Promise<WorkloadInputs> {
    const [weeklyResult, projectResult] = await Promise.all([
      this.pool.query<WorkloadWeeklyRow>(SQL_TEAM_WEEKLY, [workspaceId, periodEnd]),
      this.pool.query<WorkloadProjectRow>(SQL_PROJECT_CONC, [workspaceId, periodEnd]),
    ]);

    return {
      weeklyAggregates:     weeklyResult.rows,
      projectConcentrations: projectResult.rows,
    };
  }
}
