/**
 * ConsentRepository — reads and writes the consent_states table.
 * This is the ONLY place that touches consent_states directly.
 * All writes go through ConsentService which calls this inside a transaction.
 */

import type { DatabaseClient } from '../../shared/db/types.js';
import type { MembershipId, WorkspaceId, ConsentState } from '../../shared/types/branded.js';

export interface ConsentStateRow {
  membership_id:        MembershipId;
  state:                ConsentState;
  metrics_consent:      boolean;
  ai_narrative_consent: boolean;
  invited_at:           Date | null;
  accepted_at:          Date | null;
  consent_granted_at:   Date | null;
  paused_at:            Date | null;
  pre_pause_state:      'accepted_no_consent' | 'individual_consent' | null;
  updated_at:           Date;
}

export interface UpsertConsentStateInput {
  membershipId:        MembershipId;
  state:               ConsentState;
  metricsConsent:      boolean;
  aiNarrativeConsent:  boolean;
  invitedAt:           Date | null;
  acceptedAt:          Date | null;
  consentGrantedAt:    Date | null;
  pausedAt:            Date | null;
  prePauseState:       'accepted_no_consent' | 'individual_consent' | null;
}

export class ConsentRepository {
  constructor(private readonly db: DatabaseClient) {}

  /** Find consent state for a single membership. Used by ConsentGuard. */
  async findByMembershipId(
    membershipId: MembershipId,
    client: DatabaseClient = this.db,
  ): Promise<ConsentStateRow | null> {
    const { rows } = await client.query<ConsentStateRow>(
      `SELECT membership_id, state, metrics_consent, ai_narrative_consent,
              invited_at, accepted_at, consent_granted_at, paused_at,
              pre_pause_state, updated_at
       FROM consent_states
       WHERE membership_id = $1::uuid`,
      [membershipId],
    );
    return rows[0] ?? null;
  }

  /**
   * Upsert consent state. Always called inside a transaction alongside
   * an audit_log write (Rules §4.7.1).
   */
  async upsert(
    input: UpsertConsentStateInput,
    tx: DatabaseClient,
  ): Promise<ConsentStateRow> {
    const { rows } = await tx.query<ConsentStateRow>(
      `INSERT INTO consent_states
         (membership_id, state, metrics_consent, ai_narrative_consent,
          invited_at, accepted_at, consent_granted_at, paused_at, pre_pause_state, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9, now())
       ON CONFLICT (membership_id) DO UPDATE
         SET state                = EXCLUDED.state,
             metrics_consent      = EXCLUDED.metrics_consent,
             ai_narrative_consent = EXCLUDED.ai_narrative_consent,
             invited_at           = COALESCE(consent_states.invited_at, EXCLUDED.invited_at),
             accepted_at          = COALESCE(consent_states.accepted_at, EXCLUDED.accepted_at),
             consent_granted_at   = COALESCE(consent_states.consent_granted_at, EXCLUDED.consent_granted_at),
             paused_at            = EXCLUDED.paused_at,
             pre_pause_state      = EXCLUDED.pre_pause_state,
             updated_at           = now()
       RETURNING membership_id, state, metrics_consent, ai_narrative_consent,
                 invited_at, accepted_at, consent_granted_at, paused_at,
                 pre_pause_state, updated_at`,
      [
        input.membershipId,
        input.state,
        input.metricsConsent,
        input.aiNarrativeConsent,
        input.invitedAt,
        input.acceptedAt,
        input.consentGrantedAt,
        input.pausedAt,
        input.prePauseState,
      ],
    );
    const row = rows[0];
    if (!row) throw new Error('upsert_consent_state returned no rows');
    return row;
  }

  /**
   * Compute the consent fingerprint for a workspace.
   * Used as a Redis cache key component (Rules §4.6.1).
   * Changes whenever any member's consent state or flags change.
   */
  async getFingerprint(
    workspaceId: WorkspaceId,
    client: DatabaseClient = this.db,
  ): Promise<string | null> {
    const { rows } = await client.query<{ fingerprint: string | null }>(
      `SELECT md5(
         string_agg(
           cs.membership_id::text
             || ':' || cs.state
             || ':' || cs.metrics_consent::text
             || ':' || cs.ai_narrative_consent::text,
           ','
           ORDER BY cs.membership_id
         )
       ) AS fingerprint
       FROM consent_states cs
       INNER JOIN memberships m ON m.id = cs.membership_id
       WHERE m.workspace_id = $1::uuid
         AND m.status != 'removed'`,
      [workspaceId],
    );
    return rows[0]?.fingerprint ?? null;
  }

  /** Returns all consent states for a workspace (used by member list, batch checks). */
  async findAllForWorkspace(
    workspaceId: WorkspaceId,
    client: DatabaseClient = this.db,
  ): Promise<ConsentStateRow[]> {
    const { rows } = await client.query<ConsentStateRow>(
      `SELECT cs.membership_id, cs.state, cs.metrics_consent, cs.ai_narrative_consent,
              cs.invited_at, cs.accepted_at, cs.consent_granted_at, cs.paused_at,
              cs.pre_pause_state, cs.updated_at
       FROM consent_states cs
       INNER JOIN memberships m ON m.id = cs.membership_id
       WHERE m.workspace_id = $1::uuid
         AND m.status != 'removed'`,
      [workspaceId],
    );
    return rows;
  }
}
