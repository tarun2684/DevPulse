/**
 * skill-profile.repository.ts — Module 9.6 Skill and Focus Profile data access.
 *
 * Raw SQL only, no ORM (Rules §5.1).  All queries use positional $N bindings.
 *
 * Privacy: this repository has no ConsentGuard — the caller (service) is
 * responsible for applying the correct sharing gate before calling
 * getSharedProfile().  The getSharedProfile() query filters on
 * shared_with_manager=TRUE in SQL so even a service bug can't leak a
 * non-shared profile.
 */

import { readFileSync }              from 'fs';
import { join, dirname }             from 'path';
import { fileURLToPath }             from 'url';
import type { DatabaseClient, DatabaseTransaction } from '../../shared/db/types.js';
import type { WorkspaceId, MembershipId, UserId }   from '../../shared/types/branded.js';
import type {
  SkillProfileRow,
  ShareUpdateRow,
  SkillProfileSharedRow,
  IntentDistributionRow,
  PrReviewCountsRow,
} from './skill-profile.schemas.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const sqlDir    = join(__dirname, '../../../sql/skill-profile');

function sql(file: string): string {
  return readFileSync(join(sqlDir, file), 'utf-8');
}

const Q = {
  selectSkillProfile:       sql('select_skill_profile.sql'),
  selectSkillProfileShared: sql('select_skill_profile_shared.sql'),
  upsertSkillProfile:       sql('upsert_skill_profile.sql'),
  updateSharing:            sql('update_sharing.sql'),
  selectIntentDistribution: sql('select_intent_distribution.sql'),
  selectFilePathHints:      sql('select_file_path_hints.sql'),
  selectPrReviewCounts:     sql('select_pr_review_counts.sql'),
};

export class SkillProfileRepository {
  constructor(private readonly db: DatabaseClient) {}

  // ── Developer-self read ───────────────────────────────────────────────────

  async getProfile(membershipId: MembershipId): Promise<SkillProfileRow | null> {
    const result = await this.db.query<SkillProfileRow>(
      Q.selectSkillProfile,
      [membershipId],
    );
    return result.rows[0] ?? null;
  }

  // ── Manager read (shared only) ────────────────────────────────────────────

  /**
   * Returns the profile only when shared_with_manager = TRUE.
   * Returns null when profile does not exist OR is not shared.
   * Callers MUST NOT distinguish these two null cases — both surface as 404.
   */
  async getSharedProfile(
    membershipId: MembershipId,
    workspaceId:  WorkspaceId,
  ): Promise<SkillProfileSharedRow | null> {
    const result = await this.db.query<SkillProfileSharedRow>(
      Q.selectSkillProfileShared,
      [membershipId, workspaceId],
    );
    return result.rows[0] ?? null;
  }

  // ── Worker writes ─────────────────────────────────────────────────────────

  async upsertProfile(
    membershipId: MembershipId,
    workspaceId:  WorkspaceId,
    dimensions:   Record<string, number>,
    history:      Array<{ computed_at: string; dimensions: Record<string, number> }>,
    computedAt:   Date,
  ): Promise<SkillProfileRow> {
    const result = await this.db.query<SkillProfileRow>(
      Q.upsertSkillProfile,
      [membershipId, workspaceId, JSON.stringify(dimensions), JSON.stringify(history), computedAt],
    );
    return result.rows[0]!;
  }

  // ── Sharing toggle ────────────────────────────────────────────────────────

  async updateSharing(
    membershipId:      MembershipId,
    sharedWithManager: boolean,
    client:            DatabaseTransaction,
  ): Promise<ShareUpdateRow | null> {
    const result = await client.query<ShareUpdateRow>(
      Q.updateSharing,
      [membershipId, sharedWithManager],
    );
    return result.rows[0] ?? null;
  }

  // ── Worker data gathering ─────────────────────────────────────────────────

  async getIntentDistribution(
    membershipId: MembershipId,
    workspaceId:  WorkspaceId,
    sinceDate:    string,
  ): Promise<IntentDistributionRow[]> {
    const result = await this.db.query<IntentDistributionRow>(
      Q.selectIntentDistribution,
      [membershipId, workspaceId, sinceDate],
    );
    return result.rows;
  }

  async getFilePathHints(
    membershipId: MembershipId,
    workspaceId:  WorkspaceId,
    sinceDate:    string,
  ): Promise<string[]> {
    const result = await this.db.query<{ file_path: string }>(
      Q.selectFilePathHints,
      [membershipId, workspaceId, sinceDate],
    );
    return result.rows.map(r => r.file_path);
  }

  async getPrReviewCounts(
    membershipId: MembershipId,
    workspaceId:  WorkspaceId,
    sinceDate:    string,
  ): Promise<PrReviewCountsRow> {
    const result = await this.db.query<PrReviewCountsRow>(
      Q.selectPrReviewCounts,
      [membershipId, workspaceId, sinceDate],
    );
    return result.rows[0] ?? { prs_authored: 0, prs_reviewed: 0 };
  }

  /** Resolve the membership for a (userId, workspaceId) pair. */
  async findMembershipId(
    userId:      UserId,
    workspaceId: WorkspaceId,
  ): Promise<MembershipId | null> {
    const result = await this.db.query<{ membership_id: string }>(
      `SELECT id AS membership_id
         FROM memberships
        WHERE user_id      = $1
          AND workspace_id = $2
          AND removed_at   IS NULL
        LIMIT 1`,
      [userId, workspaceId],
    );
    return (result.rows[0]?.membership_id as MembershipId) ?? null;
  }

  /** Return all active memberships in a workspace for worker enumeration. */
  async getActiveMemberships(workspaceId: WorkspaceId): Promise<Array<{ membership_id: string; user_id: string }>> {
    const result = await this.db.query<{ membership_id: string; user_id: string }>(
      `SELECT id AS membership_id, user_id
         FROM memberships
        WHERE workspace_id = $1
          AND removed_at   IS NULL
          AND status       = 'active'`,
      [workspaceId],
    );
    return result.rows;
  }

  /** Check whether a membership has ≥ 30 days of commit history. */
  async hasSufficientHistory(
    membershipId: MembershipId,
    workspaceId:  WorkspaceId,
  ): Promise<boolean> {
    const result = await this.db.query<{ sufficient: boolean }>(
      `SELECT COUNT(DISTINCT week_start) >= 4 AS sufficient
         FROM dev_weekly_aggregates
        WHERE membership_id = $1
          AND workspace_id  = $2
          AND commits       > 0`,
      [membershipId, workspaceId],
    );
    return result.rows[0]?.sufficient ?? false;
  }
}
