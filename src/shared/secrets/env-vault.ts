/**
 * EnvSecretsVault — in-memory vault for local development and tests.
 *
 * Stores secrets in a Map<string, string>.  Secrets do NOT persist across
 * process restarts — that is intentional for a dev environment.
 *
 * To pre-seed secrets from environment variables (e.g. for a local GitHub
 * App token), add them in the app bootstrap:
 *
 *   const vault = new EnvSecretsVault();
 *   if (process.env.GITHUB_DEV_TOKEN) {
 *     await vault.store('dev/github', process.env.GITHUB_DEV_TOKEN);
 *   }
 *
 * In staging/production, inject AwsSecretsVault or GcpSecretsVault instead.
 * The interface is identical; the concrete class is resolved via the DI
 * container (or a factory function in bootstrap).
 */

import { AppError } from '../errors/codes.js';
import type { SecretsVault } from './vault.js';

export class EnvSecretsVault implements SecretsVault {
  private readonly secrets = new Map<string, string>();

  async store(ref: string, secret: string): Promise<void> {
    this.secrets.set(ref, secret);
  }

  async retrieve(ref: string): Promise<string> {
    const value = this.secrets.get(ref);
    if (value === undefined) {
      // Internal error — caller should never request a ref that doesn't exist.
      throw new AppError('INTERNAL_ERROR', { reason: `Secret not found at ref: ${ref}` });
    }
    return value;
  }

  async delete(ref: string): Promise<void> {
    this.secrets.delete(ref);
  }

  async exists(ref: string): Promise<boolean> {
    return this.secrets.has(ref);
  }
}
