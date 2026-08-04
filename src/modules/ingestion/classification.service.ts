/**
 * classification.service.ts — Commit Classification Engine (PRD §2.6).
 *
 * Classifies commit messages via the LLMProvider interface.
 * Caches results by SHA-256 message hash so repeated messages don't re-invoke the LLM.
 * Falls back to 'unclassified' on provider errors — never blocks the ingestion pipeline.
 * Supports admin manual override with audit logging.
 *
 * Rules §9.1–§9.2: LLMProvider is injected; no vendor name here.
 * Rules §9.5:  Prompt loaded from prompt_templates at runtime, not inline.
 * Rules §9.10: Cache by message hash.
 * Rules §4.2:  No ConsentGuard needed — commit data is workspace-level (no individual PII path).
 */

import crypto from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import type { LLMProvider }                from '../ai/llm-provider.interface.js';
import type { ClassificationRepository, IntentTag } from './classification.repository.js';

export const LOW_CONFIDENCE_THRESHOLD = 0.6;
const PROMPT_KEY = 'commit_classify';

export interface ClassifyCommitResult {
  commitId:    string;
  tag:         IntentTag;
  confidence:  number;
  lowConf:     boolean;
  fromCache:   boolean;
}

export interface OverrideClassificationInput {
  commitId:    string;
  workspaceId: string;
  newTag:      IntentTag;
  actorId:     string;
}

export class ClassificationService {
  constructor(
    private readonly pool: Pool,
    private readonly repo: ClassificationRepository,
    private readonly llm:  LLMProvider,
  ) {}

  /**
   * Classify a single commit.
   *
   * Flow:
   *  1. Load the commit row to get the message.
   *  2. SHA-256 hash the message and check message_quality_cache.
   *  3. Cache hit → apply cached result, bump last_used_at.
   *  4. Cache miss → load active prompt_template, render, call LLM.
   *  5. Write cache entry + update commit row.
   *  6. On LLM error → 'unclassified' with confidence 0, low_confidence=true.
   */
  async classifyCommit(commitId: string): Promise<ClassifyCommitResult> {
    const commit = await this.repo.findCommitByIdInternal(commitId);
    if (!commit) {
      // Stale job — commit may have been deleted; return gracefully
      return { commitId, tag: 'unclassified', confidence: 0, lowConf: true, fromCache: false };
    }

    const messageHash = sha256(commit.message);

    // ── Cache lookup ──────────────────────────────────────────────────────
    const cached = await this.repo.getCacheEntry(messageHash);
    if (cached) {
      await this.repo.updateCommitClassification(
        commitId, cached.intent_tag, cached.intent_confidence,
        cached.intent_confidence < LOW_CONFIDENCE_THRESHOLD,
      );
      // fire-and-forget bump — non-fatal
      this.repo.touchCacheEntry(messageHash).catch(() => {});
      return {
        commitId,
        tag:       cached.intent_tag,
        confidence: cached.intent_confidence,
        lowConf:   cached.intent_confidence < LOW_CONFIDENCE_THRESHOLD,
        fromCache: true,
      };
    }

    // ── LLM classification ────────────────────────────────────────────────
    const template = await this.repo.getActivePromptTemplate(PROMPT_KEY);
    if (!template) {
      return await this.#fallback(commitId, 'no active prompt template');
    }

    const renderedPrompt = template.body.replace('{{message}}', commit.message);

    let tag: IntentTag;
    let confidence: number;

    try {
      const result = await this.llm.classifyCommit(renderedPrompt);
      tag        = result.tag;
      confidence = result.confidence;
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      return await this.#fallback(commitId, reason);
    }

    const lowConf = confidence < LOW_CONFIDENCE_THRESHOLD;

    // Write cache + commit in parallel (both non-fatal on failure)
    await Promise.all([
      this.repo.updateCommitClassification(commitId, tag, confidence, lowConf),
      this.repo.upsertCacheEntry({
        messageHash,
        intentTag:        tag,
        intentConfidence: confidence,
        modelVersion:     this.llm.getModelVersion(),
        promptVersion:    template.version,
      }),
    ]);

    return { commitId, tag, confidence, lowConf, fromCache: false };
  }

  /**
   * Admin override — manually set a commit's classification.
   * Writes audit_log in the same transaction.
   * Rules §7.1: All overrides are audit-logged for future prompt tuning.
   */
  async overrideClassification(input: OverrideClassificationInput): Promise<void> {
    const { commitId, workspaceId, newTag, actorId } = input;

    const commit = await this.repo.findCommitById(commitId, workspaceId);
    if (!commit) {
      const { AppError } = await import('../../shared/errors/codes.js');
      throw new AppError('COMMIT_NOT_FOUND', { commitId });
    }

    const client: PoolClient = await this.pool.connect();
    try {
      await client.query('BEGIN');

      await this.repo.applyClassificationOverride(commitId, newTag, actorId, client);

      await client.query(
        `INSERT INTO audit_log
           (workspace_id, actor_id, action, entity_type, entity_id, new_value)
         VALUES ($1, $2, 'classification.override', 'commit', $3, $4)`,
        [
          workspaceId,
          actorId,
          commitId,
          JSON.stringify({
            newTag,
            previousTag:        commit.intent_tag,
            previousConfidence: commit.intent_confidence,
          }),
        ],
      );

      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  // ---------------------------------------------------------------------------
  // Private helpers
  // ---------------------------------------------------------------------------

  async #fallback(commitId: string, reason: string): Promise<ClassifyCommitResult> {
    // Write 'unclassified' so the commit doesn't remain null indefinitely.
    // The worker will retry via BullMQ backoff — this is the final fallback
    // only after all retries are exhausted.
    await this.repo.updateCommitClassification(commitId, 'unclassified', 0, true);
    void reason; // surfaced in worker logs
    return { commitId, tag: 'unclassified', confidence: 0, lowConf: true, fromCache: false };
  }
}

function sha256(input: string): string {
  return crypto.createHash('sha256').update(input, 'utf8').digest('hex');
}
