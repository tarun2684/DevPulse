/**
 * classification.repository.ts — DB access for Module 2.6 Commit Classification.
 *
 * Reads/writes:
 *   - commits.intent_* columns (classification result + overrides)
 *   - message_quality_cache (cache hit/miss for LLM calls)
 *   - prompt_templates (load active prompt by key)
 */

import type { Pool, PoolClient } from 'pg';

// ---------------------------------------------------------------------------
// Row types
// ---------------------------------------------------------------------------

export type IntentTag =
  | 'feature' | 'bugfix' | 'refactor' | 'test' | 'docs' | 'chore' | 'unclassified';

export interface CommitClassificationRow {
  id:                    string;
  workspace_id:          string;
  repository_id:         string;
  sha:                   string;
  message:               string;
  author_membership_id:  string | null;
  intent_tag:            IntentTag | null;
  intent_confidence:     number | null;
  intent_low_confidence: boolean;
  intent_overridden_by:  string | null;
  intent_override_at:    Date | null;
}

export interface MessageQualityCacheRow {
  message_hash:      string;
  intent_tag:        IntentTag;
  intent_confidence: number;
  model_version:     string;
  prompt_version:    number;
  created_at:        Date;
  last_used_at:      Date;
}

export interface PromptTemplateRow {
  id:         string;
  key:        string;
  version:    number;
  body:       string;
  active:     boolean;
  created_at: Date;
}

// ---------------------------------------------------------------------------
// Repository
// ---------------------------------------------------------------------------

export class ClassificationRepository {
  constructor(private readonly pool: Pool) {}

  /**
   * Fetch a commit row by ID, scoped to a workspace.
   * Returns null if not found or workspace mismatch.
   */
  async findCommitById(
    commitId: string,
    workspaceId: string,
  ): Promise<CommitClassificationRow | null> {
    const { rows } = await this.pool.query<CommitClassificationRow>(
      `SELECT id, workspace_id, repository_id, sha, message,
              author_membership_id,
              intent_tag, intent_confidence, intent_low_confidence,
              intent_overridden_by, intent_override_at
         FROM commits
        WHERE id = $1
          AND workspace_id = $2`,
      [commitId, workspaceId],
    );
    return rows[0] ?? null;
  }

  /**
   * Fetch a commit row by ID (no workspace scope — used internally by worker).
   */
  async findCommitByIdInternal(commitId: string): Promise<CommitClassificationRow | null> {
    const { rows } = await this.pool.query<CommitClassificationRow>(
      `SELECT id, workspace_id, repository_id, sha, message,
              author_membership_id,
              intent_tag, intent_confidence, intent_low_confidence,
              intent_overridden_by, intent_override_at
         FROM commits
        WHERE id = $1`,
      [commitId],
    );
    return rows[0] ?? null;
  }

  /**
   * Write classification result back to the commit row.
   * Called by the classification worker after a successful LLM call or cache hit.
   */
  async updateCommitClassification(
    commitId: string,
    tag: IntentTag,
    confidence: number,
    lowConfidence: boolean,
    client?: PoolClient,
  ): Promise<void> {
    const db = client ?? this.pool;
    await db.query(
      `UPDATE commits
          SET intent_tag            = $2,
              intent_confidence     = $3,
              intent_low_confidence = $4
        WHERE id = $1`,
      [commitId, tag, confidence, lowConfidence],
    );
  }

  /**
   * Apply a manual admin override to a commit classification.
   * The override_by/override_at columns record who changed it for prompt-tuning.
   * Must be called within a transaction that also writes audit_log.
   */
  async applyClassificationOverride(
    commitId: string,
    tag: IntentTag,
    overriddenBy: string,
    client: PoolClient,
  ): Promise<void> {
    await client.query(
      `UPDATE commits
          SET intent_tag            = $2,
              intent_confidence     = 1.0,
              intent_low_confidence = FALSE,
              intent_overridden_by  = $3,
              intent_override_at    = now()
        WHERE id = $1`,
      [commitId, tag, overriddenBy],
    );
  }

  // ---------------------------------------------------------------------------
  // message_quality_cache
  // ---------------------------------------------------------------------------

  /** Returns a cached classification if it exists for this message hash. */
  async getCacheEntry(messageHash: string): Promise<MessageQualityCacheRow | null> {
    const { rows } = await this.pool.query<MessageQualityCacheRow>(
      `SELECT message_hash, intent_tag, intent_confidence, model_version,
              prompt_version, created_at, last_used_at
         FROM message_quality_cache
        WHERE message_hash = $1`,
      [messageHash],
    );
    return rows[0] ?? null;
  }

  /**
   * Upsert a cache entry.  On conflict (same hash) — update if model/prompt version is newer,
   * otherwise just bump last_used_at.
   */
  async upsertCacheEntry(entry: {
    messageHash:     string;
    intentTag:       IntentTag;
    intentConfidence: number;
    modelVersion:    string;
    promptVersion:   number;
  }): Promise<void> {
    await this.pool.query(
      `INSERT INTO message_quality_cache
         (message_hash, intent_tag, intent_confidence, model_version, prompt_version)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (message_hash) DO UPDATE
         SET intent_tag        = EXCLUDED.intent_tag,
             intent_confidence = EXCLUDED.intent_confidence,
             model_version     = EXCLUDED.model_version,
             prompt_version    = EXCLUDED.prompt_version,
             last_used_at      = now()`,
      [
        entry.messageHash,
        entry.intentTag,
        entry.intentConfidence,
        entry.modelVersion,
        entry.promptVersion,
      ],
    );
  }

  /** Bump last_used_at on a cache hit without changing the classification. */
  async touchCacheEntry(messageHash: string): Promise<void> {
    await this.pool.query(
      `UPDATE message_quality_cache
          SET last_used_at = now()
        WHERE message_hash = $1`,
      [messageHash],
    );
  }

  // ---------------------------------------------------------------------------
  // prompt_templates
  // ---------------------------------------------------------------------------

  /** Load the currently active template for a given key (e.g. 'commit_classify'). */
  async getActivePromptTemplate(key: string): Promise<PromptTemplateRow | null> {
    const { rows } = await this.pool.query<PromptTemplateRow>(
      `SELECT id, key, version, body, active, created_at
         FROM prompt_templates
        WHERE key = $1
          AND active = TRUE
        ORDER BY version DESC
        LIMIT 1`,
      [key],
    );
    return rows[0] ?? null;
  }
}
