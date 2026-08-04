/**
 * AiSettingsService — manages workspace_ai_settings (PRD §4.1).
 *
 * Rules enforced:
 * §4.7.1 / §13.8  Every mutating operation writes audit_log in the same
 *                 transaction as the update.
 * §9.4            provider_key is a config value — validated against the
 *                 closed AiProviderKeySchema set, no code branching here.
 * §5.6.4          daily_cost_cap_usd_cents stored as BIGINT cents.
 *
 * No ConsentGuard — workspace-level configuration, not individual developer
 * data (Rules §4.2.1).
 */

import type { DatabaseTransaction } from '../../shared/db/types.js';
import type { WorkspaceId, UserId } from '../../shared/types/branded.js';
import type { AuditRepository } from '../audit/audit.repository.js';
import type { AiSettingsRepository, WorkspaceAiSettingsRow } from './ai-settings.repository.js';
import type {
  AiSettingsResponse,
  UpdateAiSettingsBody,
  AiUsageResponse,
} from './ai-settings.schemas.js';

export class AiSettingsService {
  constructor(
    private readonly settingsRepo: AiSettingsRepository,
    private readonly auditRepo:    AuditRepository,
    private readonly withTx:       DatabaseTransaction,
  ) {}

  /**
   * Returns the workspace's current AI settings, falling back to defaults
   * if no row has been created yet.
   *
   * @example
   * const settings = await service.get(workspaceId);
   * // => { workspace_id: '...', ai_enabled: true, provider_key: 'anthropic', ... }
   */
  async get(workspaceId: WorkspaceId): Promise<AiSettingsResponse> {
    const row = await this.settingsRepo.find(workspaceId);
    return this.#toResponse(row);
  }

  /**
   * Applies a partial update to the workspace's AI settings (read-modify-
   * write), writing audit_log in the same transaction.
   *
   * @example toggle AI off
   * await service.update(wsId, adminUserId, { ai_enabled: false });
   *
   * @example swap to the mock provider (CI smoke test)
   * await service.update(wsId, adminUserId, { provider_key: 'mock' });
   */
  async update(
    workspaceId: WorkspaceId,
    actorUserId: UserId,
    body:        UpdateAiSettingsBody,
  ): Promise<AiSettingsResponse> {
    return this.withTx(async (tx) => {
      const before = await this.settingsRepo.find(workspaceId, tx);

      const target = {
        workspaceId,
        aiEnabled:            body.ai_enabled               ?? before.ai_enabled,
        providerKey:          body.provider_key             ?? before.provider_key,
        insightFrequency:     body.insight_frequency        ?? before.insight_frequency,
        insightSensitivity:   body.insight_sensitivity      ?? before.insight_sensitivity,
        dailyCostCapUsdCents: body.daily_cost_cap_usd_cents ?? Number(before.daily_cost_cap_usd_cents),
      };

      const after = await this.settingsRepo.upsert(target, tx);

      await this.auditRepo.insert(
        {
          workspaceId,
          actorUserId,
          actionType: 'ai_settings.updated',
          targetType: 'workspace_ai_settings',
          targetId:   workspaceId,
          priorState: {
            ai_enabled:               before.ai_enabled,
            provider_key:             before.provider_key,
            insight_frequency:        before.insight_frequency,
            insight_sensitivity:      before.insight_sensitivity,
            daily_cost_cap_usd_cents: Number(before.daily_cost_cap_usd_cents),
          },
          newState: {
            ai_enabled:               after.ai_enabled,
            provider_key:             after.provider_key,
            insight_frequency:        after.insight_frequency,
            insight_sensitivity:      after.insight_sensitivity,
            daily_cost_cap_usd_cents: Number(after.daily_cost_cap_usd_cents),
          },
          metadata: {},
        },
        tx,
      );

      return this.#toResponse(after);
    });
  }

  /**
   * Returns AI usage counters for a date range plus today's cost-cap status
   * (Rules §9.10 — alert fires at 80% of daily_cost_cap_usd_cents).
   *
   * @example
   * const usage = await service.getUsage(wsId, '2026-06-06', '2026-06-12');
   * // => { items: [...], daily_cost_cap_usd_cents: 1000, today_cost_usd_cents: 87, cap_alert: false }
   */
  async getUsage(
    workspaceId: WorkspaceId,
    fromDate: string,
    toDate: string,
  ): Promise<AiUsageResponse> {
    const settings = await this.settingsRepo.find(workspaceId);
    const items = await this.settingsRepo.listUsage(workspaceId, fromDate, toDate);

    const today = new Date().toISOString().slice(0, 10);
    const todayCostUsdCents = items
      .filter((i) => i.date === today)
      .reduce((sum, i) => sum + Number(i.estimated_cost_usd_cents), 0);

    const cap = Number(settings.daily_cost_cap_usd_cents);

    return {
      items: items.map((i) => ({
        date:                     i.date,
        provider_key:             i.provider_key,
        call_count:               Number(i.call_count),
        estimated_cost_usd_cents: Number(i.estimated_cost_usd_cents),
      })),
      daily_cost_cap_usd_cents: cap,
      today_cost_usd_cents:     todayCostUsdCents,
      cap_alert:                todayCostUsdCents >= cap * 0.8,
    };
  }

  #toResponse(row: WorkspaceAiSettingsRow): AiSettingsResponse {
    return {
      workspace_id:             row.workspace_id as string,
      ai_enabled:               row.ai_enabled,
      provider_key:             row.provider_key,
      insight_frequency:        row.insight_frequency,
      insight_sensitivity:      row.insight_sensitivity,
      daily_cost_cap_usd_cents: Number(row.daily_cost_cap_usd_cents),
      updated_at:               row.updated_at.toISOString(),
    };
  }
}
