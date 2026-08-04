/**
 * AiSettingsAdminRepository — SQL access for Module 11.6 AI Settings admin
 * endpoints and the ai.cost_persist / ai.cost_month_reset workers.
 *
 * Rules:
 * §5.1.1 — all SQL in .sql files.
 * §7.8   — maps SQL rows → domain types; no business logic.
 */

import { readFileSync }        from 'node:fs';
import { fileURLToPath }       from 'node:url';
import { join, dirname }       from 'node:path';
import type { DatabaseClient } from '../../shared/db/types.js';
import type { WorkspaceId }    from '../../shared/types/branded.js';

// ── SQL loader ────────────────────────────────────────────────────────────────

const __dir = dirname(fileURLToPath(import.meta.url));
const sql   = (file: string) =>
  readFileSync(join(__dir, '../../../sql/ai', file), 'utf8');

const GET_AI_SETTINGS_ADMIN  = sql('get_ai_settings_admin.sql');
const UPDATE_AI_SETTINGS_ADMIN = sql('update_ai_settings_admin.sql');
const INCREMENT_MONTH_COST   = sql('increment_month_cost.sql');
const DISABLE_AI_COST_CAP    = sql('disable_ai_cost_cap.sql');
const RESET_MONTH_COST       = sql('reset_month_cost.sql');
const GET_SCORE_WEIGHTS      = sql('get_score_weights.sql');
const UPSERT_SCORE_WEIGHTS   = sql('upsert_score_weights.sql');
const GET_AI_FEEDBACK_SUMMARY = sql('get_ai_feedback_summary.sql');

// ── Row types ─────────────────────────────────────────────────────────────────

export interface AdminAiSettingsRow {
  workspace_id:              string;
  ai_enabled:                boolean;
  provider_key:              string;
  insight_frequency:         string;
  insight_sensitivity:       string;
  daily_cost_cap_usd_cents:  string;   // bigint from pg
  monthly_cost_cap_cents:    string;   // bigint from pg
  current_month_cost_cents:  string;   // bigint from pg
  cost_alert_threshold_pct:  number;
  last_cost_reset_at:        Date;
  created_at:                Date;
  updated_at:                Date;
}

export interface CostCheckRow {
  workspace_id:             string;
  ai_enabled:               boolean;
  monthly_cost_cap_cents:   string;
  current_month_cost_cents: string;
  cost_alert_threshold_pct: number;
  last_cost_reset_at:       Date;
  updated_at:               Date;
}

export interface ScoreWeightsRow {
  workspace_id:           string;
  consistency_w:          number;
  depth_w:                number;
  message_quality_w:      number;
  review_participation_w: number;
  spread_w:               number;
  updated_at:             Date;
}

export interface FeedbackSummaryRow {
  workspace_id:     string;
  prompt_key:       string | null;
  prompt_version:   string | null;
  total_insights:   string;    // bigint from pg
  feedback_count:   string;
  accurate_count:   string;
  inaccurate_count: string;
  accuracy_rate:    string | null;  // numeric from pg
}

// ── Repository ────────────────────────────────────────────────────────────────

export class AiSettingsAdminRepository {
  constructor(private readonly db: DatabaseClient) {}

  async findAdminSettings(
    workspaceId: WorkspaceId,
    client: DatabaseClient = this.db,
  ): Promise<AdminAiSettingsRow | null> {
    const { rows } = await client.query<AdminAiSettingsRow>(
      GET_AI_SETTINGS_ADMIN,
      [workspaceId],
    );
    return rows[0] ?? null;
  }

  async upsertAdminSettings(
    input: {
      workspaceId:            WorkspaceId;
      aiEnabled:              boolean;
      providerKey:            string;
      insightFrequency:       string;
      insightSensitivity:     string;
      dailyCostCapUsdCents:   number;
      monthlyCostCapCents:    number;
      costAlertThresholdPct:  number;
    },
    client: DatabaseClient,
  ): Promise<AdminAiSettingsRow> {
    const { rows } = await client.query<AdminAiSettingsRow>(
      UPDATE_AI_SETTINGS_ADMIN,
      [
        input.workspaceId,
        input.aiEnabled,
        input.providerKey,
        input.insightFrequency,
        input.insightSensitivity,
        input.dailyCostCapUsdCents,
        input.monthlyCostCapCents,
        input.costAlertThresholdPct,
      ],
    );
    const row = rows[0];
    if (!row) throw new Error('upsert_ai_settings_admin returned no rows');
    return row;
  }

  /**
   * Increments current_month_cost_cents by costDeltaCents.
   * Returns the updated row for threshold evaluation.
   * Called inside the ai.cost_persist worker transaction.
   */
  async incrementMonthCost(
    workspaceId:     WorkspaceId,
    costDeltaCents:  number,
    client:          DatabaseClient,
  ): Promise<CostCheckRow | null> {
    const { rows } = await client.query<CostCheckRow>(
      INCREMENT_MONTH_COST,
      [workspaceId, costDeltaCents],
    );
    return rows[0] ?? null;
  }

  /**
   * Auto-disables AI when monthly cap is exhausted.
   * Only updates if ai_enabled=true — returns null if already disabled.
   * Called inside a transaction with audit_log write.
   */
  async disableByCapExhaustion(
    workspaceId: WorkspaceId,
    client:      DatabaseClient,
  ): Promise<CostCheckRow | null> {
    const { rows } = await client.query<CostCheckRow>(
      DISABLE_AI_COST_CAP,
      [workspaceId],
    );
    return rows[0] ?? null;
  }

  /**
   * Resets monthly cost counter. Guards against double-firing via
   * the last_cost_reset_at < monthStart predicate in the SQL.
   * Returns updated row, or null if guard blocked the reset.
   */
  async resetMonthCost(
    workspaceId: WorkspaceId,
    monthStart:  Date,
    client:      DatabaseClient = this.db,
  ): Promise<{ workspace_id: string; current_month_cost_cents: string; last_cost_reset_at: Date } | null> {
    const { rows } = await client.query<{
      workspace_id: string;
      current_month_cost_cents: string;
      last_cost_reset_at: Date;
    }>(
      RESET_MONTH_COST,
      [workspaceId, monthStart],
    );
    return rows[0] ?? null;
  }

  async findScoreWeights(
    workspaceId: WorkspaceId,
    client: DatabaseClient = this.db,
  ): Promise<ScoreWeightsRow | null> {
    const { rows } = await client.query<ScoreWeightsRow>(
      GET_SCORE_WEIGHTS,
      [workspaceId],
    );
    return rows[0] ?? null;
  }

  async upsertScoreWeights(
    input: {
      workspaceId:           WorkspaceId;
      consistencyW:          number;
      depthW:                number;
      messageQualityW:       number;
      reviewParticipationW:  number;
      spreadW:               number;
    },
    client: DatabaseClient,
  ): Promise<ScoreWeightsRow> {
    const { rows } = await client.query<ScoreWeightsRow>(
      UPSERT_SCORE_WEIGHTS,
      [
        input.workspaceId,
        input.consistencyW,
        input.depthW,
        input.messageQualityW,
        input.reviewParticipationW,
        input.spreadW,
      ],
    );
    const row = rows[0];
    if (!row) throw new Error('upsert_score_weights returned no rows');
    return row;
  }

  async getFeedbackSummary(
    workspaceId: WorkspaceId,
    client: DatabaseClient = this.db,
  ): Promise<FeedbackSummaryRow[]> {
    const { rows } = await client.query<FeedbackSummaryRow>(
      GET_AI_FEEDBACK_SUMMARY,
      [workspaceId],
    );
    return rows;
  }
}
