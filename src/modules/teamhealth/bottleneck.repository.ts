/**
 * bottleneck.repository.ts — Module 15.3 Bottleneck Detection read queries.
 *
 * Three detection queries, each backed by a dedicated SQL file in
 * sql/teamhealth/:
 *
 *   findStuckPrs              — workflow_stuck_prs: open PRs open > threshold hours.
 *   findTopReviewer           — review_bottleneck: reviewer with highest PR-review share.
 *   findConcentratedProjects  — critical_project_single_contributor: per-project top-contributor ratio.
 *
 * All queries are read-only. Writes go through AnomalyRepository (Module 8).
 * This repository does NOT call ConsentGuard — detection always runs over
 * raw membership_ids (Rules §4.10.1 compute/read split). Consent-aware
 * naming in anomaly responses is handled by anomaly.service.ts (Module 8).
 */

import { readFileSync } from 'node:fs';
import { join }        from 'node:path';
import type { DatabaseClient } from '../../shared/db/types.js';
import type { WorkspaceId }   from '../../shared/types/branded.js';

const SQL_DIR = join(new URL('.', import.meta.url).pathname, '../../../sql/teamhealth');

function sql(name: string): string {
  return readFileSync(join(SQL_DIR, name), 'utf8');
}

export interface StuckPrsRow {
  stuck_count:  number;
  total_open:   number;
}

export interface TopReviewerRow {
  reviewer_membership_id: string;
  top_reviewer_count:     number;
  total_reviewed:         number;
}

export interface ProjectConcentrationRow {
  project_id:                   string;
  project_name:                 string;
  total_commits:                number;
  contributor_count:            number;
  top_contributor_membership_id: string | null;
  top_contributor_commits:      number;
}

export class BottleneckRepository {
  constructor(private readonly db: DatabaseClient) {}

  /**
   * Returns the count of PRs open past the stale threshold and the total
   * number of open PRs in the workspace. Returns null when there are no
   * open PRs (caller must guard against division by zero).
   */
  async findStuckPrs(
    workspaceId:         WorkspaceId,
    staleThresholdHours: number,
    client: DatabaseClient = this.db,
  ): Promise<StuckPrsRow | null> {
    const { rows } = await client.query<StuckPrsRow>(
      sql('select_stuck_prs.sql'),
      [workspaceId, staleThresholdHours],
    );
    const row = rows[0];
    return row ?? null;
  }

  /**
   * Returns the top reviewer in the trailing `windowDays` days together
   * with total reviewed PRs. Returns null when no reviews exist in the window.
   */
  async findTopReviewer(
    workspaceId: WorkspaceId,
    windowDays:  number,
    client: DatabaseClient = this.db,
  ): Promise<TopReviewerRow | null> {
    const { rows } = await client.query<TopReviewerRow>(
      sql('select_review_bottleneck.sql'),
      [workspaceId, windowDays],
    );
    return rows[0] ?? null;
  }

  /**
   * Returns one row per active project that had at least `minCommits` commits
   * in the trailing `windowDays` days, including each project's top
   * contributor's membership_id and their commit count.
   */
  async findConcentratedProjects(
    workspaceId: WorkspaceId,
    windowDays:  number,
    minCommits:  number,
    client: DatabaseClient = this.db,
  ): Promise<ProjectConcentrationRow[]> {
    const { rows } = await client.query<ProjectConcentrationRow>(
      sql('select_project_concentration.sql'),
      [workspaceId, windowDays, minCommits],
    );
    return rows;
  }
}
