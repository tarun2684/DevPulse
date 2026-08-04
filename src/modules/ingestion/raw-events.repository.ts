/**
 * RawEventsRepository — writes to and reads from the raw_events partitioned table.
 *
 * CRITICAL RULES:
 * §5.7.2  raw_payload MUST be stripped by payload-stripper.ts BEFORE calling insert().
 *         This repository does NOT strip — it trusts the caller.
 * §5.7.4  Storing source code is a SEV-1 incident.  Every write path MUST pass
 *         through stripSourceCode() before reaching insert().
 *
 * No FK constraints on the table — see migration 0011 header for rationale.
 * No consent guard — raw_events is a system-internal table.  Individual-data
 * access goes through normalized_events (2.5) which enforces consent.
 */

import type { DatabaseClient } from '../../shared/db/types.js';
import type { WorkspaceId }    from '../../shared/types/branded.js';

export type RawEventId = bigint & { readonly __brand: 'RawEventId' };

export interface RawEventRow {
  id:                RawEventId;
  workspace_id:      WorkspaceId;
  repository_id:     string | null;
  integration_id:    string;
  platform:          'github' | 'gitlab';
  event_type:        string;
  /** Original platform webhook header. Set by migration 0014; null for historical rows. */
  event_header:      string | null;
  platform_event_id: string;
  raw_payload:       Record<string, unknown>;
  received_at:       Date;
}

export interface InsertRawEventInput {
  workspaceId:     WorkspaceId;
  repositoryId:    string | null;
  integrationId:   string;
  platform:        'github' | 'gitlab';
  eventType:       string;
  /**
   * The original platform webhook header value before internal mapping.
   * GitHub: value of X-GitHub-Event header (e.g. 'push', 'pull_request').
   * GitLab: value of X-Gitlab-Event header (e.g. 'Push Hook', 'Merge Request Hook').
   * Stored alongside event_type so the normalization worker can re-dispatch
   * via platform-specific mappers using the original signal.
   * Added by migration 0014 — nullable for backwards compatibility.
   */
  eventHeader?:    string | null;
  platformEventId: string;
  /** MUST be pre-stripped by payload-stripper.ts — no source code. */
  rawPayload:      Record<string, unknown>;
  receivedAt?:     Date;
}

export class RawEventsRepository {
  constructor(private readonly db: DatabaseClient) {}

  /**
   * Inserts a stripped webhook payload into the correct monthly partition.
   * PostgreSQL automatically routes the row based on received_at.
   *
   * IMPORTANT: rawPayload MUST be processed by stripSourceCode() before this
   * call.  The repository does not strip — callers are responsible (Rules §5.7.2).
   */
  async insert(input: InsertRawEventInput, client: DatabaseClient = this.db): Promise<RawEventRow> {
    const { rows } = await client.query<Omit<RawEventRow, 'id' | 'raw_payload'> & { id: string }>(
      `INSERT INTO raw_events
         (workspace_id, repository_id, integration_id, platform, event_type,
          event_header, platform_event_id, raw_payload, received_at)
       VALUES ($1::uuid, $2::uuid, $3::uuid, $4::text, $5::text,
               $6::text, $7::text, $8::jsonb, COALESCE($9::timestamptz, now()))
       RETURNING id, workspace_id, repository_id, integration_id, platform,
                 event_type, event_header, platform_event_id, received_at`,
      [
        input.workspaceId, input.repositoryId, input.integrationId,
        input.platform, input.eventType, input.eventHeader ?? null, input.platformEventId,
        JSON.stringify(input.rawPayload),
        input.receivedAt ?? null,
      ],
    );
    const row = rows[0];
    if (!row) throw new Error('insert_raw_event returned no rows');
    return { ...row, id: BigInt(row.id) as RawEventId, raw_payload: input.rawPayload };
  }

  /**
   * Fetches a raw event by its BIGINT id — used by the normalization worker.
   * Returns the full row including raw_payload.
   */
  async findById(rawEventId: bigint, client: DatabaseClient = this.db): Promise<RawEventRow | null> {
    const { rows } = await client.query<Omit<RawEventRow, 'id'> & { id: string }>(
      `SELECT id, workspace_id, repository_id, integration_id, platform,
              event_type, event_header, platform_event_id, raw_payload, received_at
       FROM raw_events
       WHERE id = $1::bigint
       LIMIT 1`,
      [rawEventId],
    );
    if (!rows[0]) return null;
    return { ...rows[0], id: BigInt(rows[0].id) as RawEventId };
  }

  /** Finds a raw event by platform delivery ID within a workspace. */
  async findByDeliveryId(workspaceId: WorkspaceId, platformEventId: string, client: DatabaseClient = this.db): Promise<RawEventRow | null> {
    const { rows } = await client.query<Omit<RawEventRow, 'id'> & { id: string }>(
      `SELECT id, workspace_id, repository_id, integration_id, platform,
              event_type, platform_event_id, received_at
       FROM raw_events
       WHERE workspace_id = $1::uuid AND platform_event_id = $2::text
       ORDER BY received_at DESC LIMIT 1`,
      [workspaceId, platformEventId],
    );
    if (!rows[0]) return null;
    return { ...rows[0], id: BigInt(rows[0].id) as RawEventId };
  }

  /** Counts raw events for a workspace (partition-pruned by date range). */
  async countForWorkspace(
    workspaceId: WorkspaceId,
    fromTs:      Date | null,
    toTs:        Date | null,
    client:      DatabaseClient = this.db,
  ): Promise<bigint> {
    const { rows } = await client.query<{ event_count: string }>(
      `SELECT COUNT(*)::bigint AS event_count
       FROM raw_events
       WHERE workspace_id = $1::uuid
         AND ($2::timestamptz IS NULL OR received_at >= $2::timestamptz)
         AND ($3::timestamptz IS NULL OR received_at <= $3::timestamptz)`,
      [workspaceId, fromTs, toTs],
    );
    return BigInt(rows[0]?.event_count ?? '0');
  }

  /** Oldest received_at for a workspace (used for storage stats). */
  async oldestEventTs(workspaceId: WorkspaceId, client: DatabaseClient = this.db): Promise<Date | null> {
    const { rows } = await client.query<{ oldest: Date | null }>(
      `SELECT MIN(received_at) AS oldest FROM raw_events WHERE workspace_id = $1::uuid`,
      [workspaceId],
    );
    return rows[0]?.oldest ?? null;
  }

  /**
   * Lists current raw_events partitions from pg_catalog.
   * Used by the partition manager worker to decide what to create or drop.
   */
  async listPartitions(client: DatabaseClient = this.db): Promise<Array<{
    partition_name:      string;
    partition_bound:     string;
    size_bytes:          bigint;
    estimated_row_count: bigint;
  }>> {
    const { rows } = await client.query<{
      partition_name:      string;
      partition_bound:     string;
      size_bytes:          string;
      estimated_row_count: string;
    }>(
      `SELECT child.relname AS partition_name,
              pg_get_expr(child.relpartbound, child.oid, TRUE) AS partition_bound,
              pg_total_relation_size(child.oid)::text AS size_bytes,
              child.reltuples::bigint::text AS estimated_row_count
       FROM pg_class parent
       JOIN pg_inherits ON pg_inherits.inhparent = parent.oid
       JOIN pg_class child ON child.oid = pg_inherits.inhrelid
       WHERE parent.relname = 'raw_events' AND child.relkind = 'r'
       ORDER BY child.relname`,
      [],
    );
    return rows.map(r => ({
      partition_name:      r.partition_name,
      partition_bound:     r.partition_bound,
      size_bytes:          BigInt(r.size_bytes),
      estimated_row_count: BigInt(r.estimated_row_count),
    }));
  }
}
