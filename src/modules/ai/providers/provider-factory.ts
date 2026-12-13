/**
 * provider-factory.ts — Resolves the active LLMProvider adapter from
 * configuration (Rules §9.4).
 *
 * The active provider is `workspace_ai_settings.provider_key` for the
 * current workspace, falling back to `AI_DEFAULT_PROVIDER` env var
 * (default 'anthropic') when no workspace-specific row exists.
 *
 * Switching providers — including the CI provider-swap smoke test, which
 * sets provider_key = 'mock' — is purely this config value. No feature
 * module imports a concrete adapter directly.
 *
 * Provider keys are fetched from the secrets vault once per worker process
 * start (Rules §9.3) and cached in memory for the process lifetime — never
 * re-read per request, never sent to a client.
 */

import type { SecretsVault } from '../../../shared/secrets/vault.js';
import { aiProviderKeyRef } from '../../../shared/secrets/vault.js';
import { AppError } from '../../../shared/errors/codes.js';
import type { LLMProvider } from '../llm-provider.interface.js';
import type { WorkspaceId } from '../../../shared/types/branded.js';
import type { AiSettingsRepository } from '../ai-settings.repository.js';
import { AnthropicProvider } from './anthropic.provider.js';
import { MockProvider } from './mock.provider.js';

/** Closed set of recognised provider configuration keys. */
export type ProviderKey = 'anthropic' | 'mock';

const VALID_PROVIDER_KEYS: ReadonlySet<string> = new Set<ProviderKey>(['anthropic', 'mock']);

export interface ProviderFactoryConfig {
  /** Model ID for the Anthropic adapter, e.g. "claude-haiku-4-5-20251001". */
  anthropicModelId: string;
  /** Max tokens for short classification-style responses. */
  anthropicMaxTokens?: number;
  /** Fallback provider key when no workspace setting exists. */
  defaultProviderKey?: string;
}

/**
 * Builds LLMProvider instances by provider key. One instance is created per
 * worker process per provider key (cached) — adapters hold no per-request
 * state.
 */
export class ProviderFactory {
  private readonly cache = new Map<string, LLMProvider>();

  constructor(
    private readonly vault: SecretsVault,
    private readonly config: ProviderFactoryConfig,
    private readonly aiSettingsRepo?: AiSettingsRepository,
  ) {}

  async getForWorkspace(workspaceId: WorkspaceId): Promise<LLMProvider> {
    const settings = await this.aiSettingsRepo?.find(workspaceId);
    const providerKey = settings?.provider_key
      ?? this.config.defaultProviderKey
      ?? process.env['AI_DEFAULT_PROVIDER']
      ?? 'anthropic';
    return this.resolve(providerKey);
  }

  /**
   * Resolve a provider by configuration key, fetching its API key from the
   * secrets vault on first use.
   *
   * @throws AppError('INTERNAL_ERROR') if providerKey is not recognised.
   *
   * @example
   * const provider = await factory.resolve('anthropic');
   * const result = await provider.classifyCommit(renderedPrompt);
   */
  async resolve(providerKey: string): Promise<LLMProvider> {
    if (!VALID_PROVIDER_KEYS.has(providerKey)) {
      throw new AppError('INTERNAL_ERROR', { reason: `Unknown AI provider key: ${providerKey}` });
    }

    const cached = this.cache.get(providerKey);
    if (cached) return cached;

    const provider = await this.build(providerKey as ProviderKey);
    this.cache.set(providerKey, provider);
    return provider;
  }

  private async build(providerKey: ProviderKey): Promise<LLMProvider> {
    switch (providerKey) {
      case 'mock':
        return new MockProvider();

      case 'anthropic': {
        const apiKey = await this.vault.retrieve(aiProviderKeyRef('anthropic'));
        return new AnthropicProvider({
          apiKey,
          modelId: this.config.anthropicModelId,
          maxTokens: this.config.anthropicMaxTokens,
        });
      }
    }
  }
}
