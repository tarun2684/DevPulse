/**
 * AiSettingsRepository — reads and writes workspace_ai_settings and
 * ai_provider_usage (migration 0024, PRD §4.1).
 */

import type { DatabaseClient } from '../../shared/db/types.js';
import type { WorkspaceId } from '../../shared/types/branded.js';
import type { InsightFrequency, InsightSensitivity } from './ai-settings.schemas.js';

export interface WorkspaceAiSettingsRow {
  workspace_id:             WorkspaceId;
  ai_enabled:               boolean;
  provider_key:             string;
  insight_frequency:        InsightFrequency;
  insight_sensitivity:      InsightSensitivity;
  daily_cost_cap_usd_cents: string;
  created_at:               Date;
  updated_at:               Date;
}

export interface AiProviderUsageRow {
  workspace_id:             WorkspaceId;
  date:                     string;
  provider_key:             string;
  call_count:               string;
  estimated_cost_usd_cents: string;
}

const DEFAULTS = {
  ai_enabled: true,
  provider_key: 'anthropic',
  insight_frequency: 'daily' as InsightFrequency,
  insight_sensitivity: 'standard' as InsightSensitivity,
  daily_cost_cap_usd_cents: '1000',
};

export class AiSettingsRepository {
  constructor(private readonly db: DatabaseClient) {}

  /**
   * Returns the workspace's AI settings, or in-memory defaults (matching the
   * column DEFAULTs in migration 0024) if no row exists yet — settings rows
   * are created lazily on first update.
   */
  async find(workspaceId: WorkspaceId, client: DatabaseClient = this.db): Promise<WorkspaceAiSettingsRow> {
    const { rows } = await client.query<WorkspaceAiSettingsRow>(
      `SELECT workspace_id, ai_enabled, provider_key, insight_frequency, insight_sensitivity,
              daily_cost_cap_usd_cents, created_at, updated_at
       FROM workspace_ai_settings WHERE workspace_id = $1::uuid`,
      [workspaceId],
    );
    const row = rows[0];
    if (row) return row;

    const now = new Date();
    return {
      workspace_id: workspaceId,
      ...DEFAULTS,
      created_at: now,
      updated_at: now,
    };
  }

  /**
   * Upserts the workspace's AI settings. Only provided fields are changed —
   * callers pass the merged target state (read-modify-write at the service
   * layer).
   */
  async upsert(
    input: {
      workspaceId:           WorkspaceId;
      aiEnabled:             boolean;
      providerKey:           string;
      insightFrequency:      InsightFrequency;
      insightSensitivity:    InsightSensitivity;
      dailyCostCapUsdCents:  number;
    },
    tx: DatabaseClient,
  ): Promise<WorkspaceAiSettingsRow> {
    const { rows } = await tx.query<WorkspaceAiSettingsRow>(
      `INSERT INTO workspace_ai_settings
         (workspace_id, ai_enabled, provider_key, insight_frequency, insight_sensitivity, daily_cost_cap_usd_cents)
       VALUES ($1::uuid, $2::boolean, $3::text, $4::text, $5::text, $6::bigint)
       ON CONFLICT (workspace_id) DO UPDATE SET
         ai_enabled               = EXCLUDED.ai_enabled,
         provider_key             = EXCLUDED.provider_key,
         insight_frequency        = EXCLUDED.insight_frequency,
         insight_sensitivity      = EXCLUDED.insight_sensitivity,
         daily_cost_cap_usd_cents = EXCLUDED.daily_cost_cap_usd_cents,
         updated_at               = now()
       RETURNING workspace_id, ai_enabled, provider_key, insight_frequency, insight_sensitivity,
                 daily_cost_cap_usd_cents, created_at, updated_at`,
      [
        input.workspaceId,
        input.aiEnabled,
        input.providerKey,
        input.insightFrequency,
        input.insightSensitivity,
        input.dailyCostCapUsdCents,
      ],
    );
    const row = rows[0];
    if (!row) throw new Error('upsert_workspace_ai_settings returned no rows');
    return row;
  }

  /**
   * Returns today's usage row for (workspace, provider), or null if no AI
   * calls have been recorded yet today.
   */
  async findTodayUsage(
    workspaceId: WorkspaceId,
    providerKey: string,
    client: DatabaseClient = this.db,
  ): Promise<AiProviderUsageRow | null> {
    const { rows } = await client.query<AiProviderUsageRow>(
      `SELECT workspace_id, date::text, provider_key, call_count, estimated_cost_usd_cents
       FROM ai_provider_usage
       WHERE workspace_id = $1::uuid AND provider_key = $2::text AND date = CURRENT_DATE`,
      [workspaceId, providerKey],
    );
    return rows[0] ?? null;
  }

  /**
   * Returns usage rows for a date range (admin AI usage endpoint), most
   * recent first.
   */
  async listUsage(
    workspaceId: WorkspaceId,
    fromDate: string,
    toDate: string,
    client: DatabaseClient = this.db,
  ): Promise<AiProviderUsageRow[]> {
    const { rows } = await client.query<AiProviderUsageRow>(
      `SELECT workspace_id, date::text, provider_key, call_count, estimated_cost_usd_cents
       FROM ai_provider_usage
       WHERE workspace_id = $1::uuid AND date BETWEEN $2::date AND $3::date
       ORDER BY date DESC, provider_key ASC`,
      [workspaceId, fromDate, toDate],
    );
    return rows;
  }

  /**
   * Records one AI call against today's usage counters, upserting the row
   * for (workspace, today, provider). Called by worker processes after each
   * LLM invocation (Rules §9.10).
   */
  async recordUsage(
    workspaceId: WorkspaceId,
    providerKey: string,
    estimatedCostUsdCents: number,
    tx: DatabaseClient,
  ): Promise<AiProviderUsageRow> {
    const { rows } = await tx.query<AiProviderUsageRow>(
      `INSERT INTO ai_provider_usage (workspace_id, date, provider_key, call_count, estimated_cost_usd_cents)
       VALUES ($1::uuid, CURRENT_DATE, $2::text, 1, $3::bigint)
       ON CONFLICT (workspace_id, date, provider_key) DO UPDATE SET
         call_count               = ai_provider_usage.call_count + 1,
         estimated_cost_usd_cents = ai_provider_usage.estimated_cost_usd_cents + EXCLUDED.estimated_cost_usd_cents,
         updated_at               = now()
       RETURNING workspace_id, date::text, provider_key, call_count, estimated_cost_usd_cents`,
      [workspaceId, providerKey, estimatedCostUsdCents],
    );
    const row = rows[0];
    if (!row) throw new Error('record_ai_provider_usage returned no rows');
    return row;
  }
}
