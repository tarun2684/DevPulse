/**
 * SecretsVault — interface for the application secrets store.
 *
 * Rules §11.1.2: Secrets live in the vault.  Code references by key,
 *               never by value.
 * Rules §11.1.5: OAuth tokens, PATs, Stripe keys, and LLM keys are stored
 *               ONLY in the vault.  The database holds references (token_ref),
 *               never values.
 *
 * Token ref naming convention (integrations):
 *   workspaces/{workspaceId}/integrations/{integrationId}
 *
 * Implementations:
 *   EnvSecretsVault   — dev (in-memory Map, fast for tests)
 *   AwsSecretsVault   — production (AWS Secrets Manager)
 *   GcpSecretsVault   — production (GCP Secret Manager)
 *
 * Switching implementations is a config change — no code changes
 * (same pattern as the AI provider interface, per backend principles).
 */

export interface SecretsVault {
  /**
   * Stores (or overwrites) a secret at the given reference key.
   * For token rotation on reconnect, call store() on the existing ref — the
   * vault handles versioning internally.
   */
  store(ref: string, secret: string): Promise<void>;

  /**
   * Retrieves the current value of a secret.
   * Throws if the ref does not exist.
   */
  retrieve(ref: string): Promise<string>;

  /**
   * Deletes a secret.  Called on integration disconnect.
   * No-op if the ref does not exist (idempotent).
   */
  delete(ref: string): Promise<void>;

  /**
   * Checks whether a ref exists in the vault.
   * Used during health checks to guard against orphaned integration rows.
   */
  exists(ref: string): Promise<boolean>;
}

/**
 * Build the canonical vault key for an integration token.
 * Centralised so the format never drifts between the write and read paths.
 *
 * @example
 * const ref = integrationTokenRef(workspaceId, integrationId);
 * await vault.store(ref, rawToken);
 */
export function integrationTokenRef(workspaceId: string, integrationId: string): string {
  return `workspaces/${workspaceId}/integrations/${integrationId}`;
}

/**
 * Build the canonical vault key for a webhook HMAC secret.
 * Each monitored repository gets its own secret so a leak on one repo cannot
 * be used to forge events for another (defence-in-depth).
 *
 * Convention: workspaces/{workspaceId}/webhooks/{webhookId}
 *
 * @example
 * const ref = webhookSecretRef(workspaceId, webhookId);
 * const secret = crypto.randomBytes(32).toString('hex');
 * await vault.store(ref, secret);
 */
export function webhookSecretRef(workspaceId: string, webhookId: string): string {
  return `workspaces/${workspaceId}/webhooks/${webhookId}`;
}

/**
 * Build the canonical vault key for an AI provider API key.
 *
 * AI provider keys are global (not workspace-scoped) — they belong to the
 * DevPulse deployment, not an individual customer. Fetched once per worker
 * process at start (Rules §9.3) and never exposed to clients.
 *
 * Convention: global/ai-providers/{providerKey}
 *
 * @example
 * const ref = aiProviderKeyRef('anthropic');
 * const apiKey = await vault.retrieve(ref);
 */
export function aiProviderKeyRef(providerKey: string): string {
  return `global/ai-providers/${providerKey}`;
}
