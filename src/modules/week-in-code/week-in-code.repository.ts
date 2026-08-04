/**
 * week-in-code.repository.ts — Module 9.2 My Week in Code data access layer.
 *
 * Raw SQL only, no ORM (Rules §5.1).  All queries use positional $N bindings.
 *
 * All public methods accept a DatabaseClient so callers can pass either a
 * pool connection or a transaction client interchangeably (Rules §5.4.1).
 */

import { readFileSync }              from 'fs';
import { join, dirname }             from 'path';
import { fileURLToPath }             from 'url';
import type { DatabaseClient, DatabaseTransaction } from '../../shared/db/types.js';
import type { WorkspaceId, MembershipId, UserId }   from '../../shared/types/branded.js';
import type {
  NarrativeRow,
  WeekAggregatesRow,
  HealthNudgeRow,
  ShareRow,
} from './week-in-code.schemas.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const sqlDir    = join(__dirname, '../../../sql/week-in-code');

function sql(file: string): string {
  return readFileSync(join(sqlDir, file), 'utf-8');
}

const Q = {
  selectLatestNarrative: sql('select_latest_narrative.sql'),
  selectWeekAggregates:  sql('select_week_aggregates.sql'),
  selectHealthNudges:    sql('select_health_nudges.sql'),
  selectLatestShare:     sql('select_latest_share.sql'),
  countSharesToday:      sql('count_shares_today.sql'),
  insertShare:           sql('insert_share.sql'),
};

// ---------------------------------------------------------------------------
// Repository
// ---------------------------------------------------------------------------

export class WeekInCodeRepository {
  constructor(private readonly db: DatabaseClient) {}

  async getLatestNarrative(
    membershipId: MembershipId,
    workspaceId:  WorkspaceId,
  ): Promise<NarrativeRow | null> {
    const result = await this.db.query<NarrativeRow>(
      Q.selectLatestNarrative,
      [membershipId, workspaceId],
    );
    return result.rows[0] ?? null;
  }

  async getWeekAggregates(
    membershipId: MembershipId,
    workspaceId:  WorkspaceId,
  ): Promise<WeekAggregatesRow | null> {
    const result = await this.db.query<WeekAggregatesRow>(
      Q.selectWeekAggregates,
      [membershipId, workspaceId],
    );
    return result.rows[0] ?? null;
  }

  async getHealthNudges(
    membershipId: MembershipId,
    workspaceId:  WorkspaceId,
  ): Promise<HealthNudgeRow[]> {
    const result = await this.db.query<HealthNudgeRow>(
      Q.selectHealthNudges,
      [membershipId, workspaceId],
    );
    return result.rows;
  }

  async getLatestShare(
    membershipId: MembershipId,
    weekStart:    string,
  ): Promise<ShareRow | null> {
    const result = await this.db.query<ShareRow>(
      Q.selectLatestShare,
      [membershipId, weekStart],
    );
    return result.rows[0] ?? null;
  }

  async countSharesToday(
    membershipId: MembershipId,
    today:        string,
  ): Promise<number> {
    const result = await this.db.query<{ share_count: number }>(
      Q.countSharesToday,
      [membershipId, today],
    );
    return result.rows[0]?.share_count ?? 0;
  }

  async insertShare(
    membershipId:       MembershipId,
    weekStart:          string,
    objectKey:          string,
    signedUrl:          string,
    signedUrlExpiresAt: Date,
    client:             DatabaseTransaction,
  ): Promise<ShareRow> {
    const result = await client.query<ShareRow>(
      Q.insertShare,
      [membershipId, weekStart, objectKey, signedUrl, signedUrlExpiresAt],
    );
    return result.rows[0];
  }

  /** Look up the membership for a given (userId, workspaceId) pair. */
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
    if (!result.rows[0]) return null;
    return result.rows[0].membership_id as MembershipId;
  }
}
