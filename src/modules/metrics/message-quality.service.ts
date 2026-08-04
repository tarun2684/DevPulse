/**
 * message-quality.service.ts — Commit message quality sub-score computation.
 *
 * Resolution order for each commit message:
 *   1. Check message_quality_cache by SHA-256 hash of the commit SHA.
 *      If quality_score IS NOT NULL return cached value.
 *   2. Call LLMProvider.assessMessageQuality() with the rendered prompt.
 *      On success, write to cache (quality_is_heuristic = FALSE).
 *   3. On AI failure, compute a deterministic heuristic and cache it
 *      (quality_is_heuristic = TRUE). Rules §9.11 — never block the score
 *      computation on an AI outage.
 *
 * The service returns the AVERAGE quality score across all commits in the
 * 14-day window (minimum 1 commit), plus whether ANY heuristic was used.
 *
 * The prompt template is loaded lazily from prompt_templates (key = 'message_quality',
 * active = TRUE) the first time it is needed, then cached in-process for the
 * lifetime of the worker.
 */

import { createHash } from 'crypto';
import type { DatabaseClient } from '../../shared/db/types.js';
import type { LLMProvider } from '../ai/llm-provider.interface.js';
import type { WorkspaceId } from '../../shared/types/branded.js';

export interface MessageInput {
  sha:           string; // git SHA — used as the cache key
  messageLength: number;
  hasIssueRef:   boolean;
  fullMessage?:  string; // only needed for AI path; may be absent from DB projection
}

export interface MessageQualityResult {
  score:        number;   // 0..100 average across all messages
  isHeuristic:  boolean;  // true if ANY message used the heuristic path
}

export class MessageQualityService {
  private promptTemplate: string | null = null;

  constructor(
    private readonly llm:     LLMProvider,
    private readonly db:      DatabaseClient,
  ) {}

  // ---------------------------------------------------------------------------
  // Public API
  // ---------------------------------------------------------------------------

  /**
   * Returns the average message quality score for a list of commits.
   * Writes results to message_quality_cache.
   *
   * @example
   * const { score, isHeuristic } = await svc.scoreMessages(wsId, commits, tx);
   */
  async scoreMessages(
    workspaceId: WorkspaceId,
    messages:    MessageInput[],
    client:      DatabaseClient = this.db,
  ): Promise<MessageQualityResult> {
    if (messages.length === 0) {
      return { score: 0, isHeuristic: false };
    }

    let totalScore  = 0;
    let anyHeuristic = false;

    for (const msg of messages) {
      const { score, isHeuristic } = await this.scoreOne(workspaceId, msg, client);
      totalScore   += score;
      anyHeuristic  = anyHeuristic || isHeuristic;
    }

    return {
      score:       Math.round((totalScore / messages.length) * 10) / 10,
      isHeuristic: anyHeuristic,
    };
  }

  // ---------------------------------------------------------------------------
  // Internal
  // ---------------------------------------------------------------------------

  private async scoreOne(
    workspaceId: WorkspaceId,
    msg:         MessageInput,
    client:      DatabaseClient,
  ): Promise<{ score: number; isHeuristic: boolean }> {
    const cacheKey = buildCacheKey(msg.sha, workspaceId);

    // 1. Cache check
    const cached = await this.readCache(cacheKey, client);
    if (cached !== null) {
      return cached;
    }

    // 2. AI path
    try {
      const prompt = await this.getPromptTemplate(client);
      const rendered = renderPrompt(prompt, msg.fullMessage ?? '');
      const result   = await this.llm.assessMessageQuality(rendered);

      await this.writeCache(cacheKey, result.score, result.confidence, false, client);
      return { score: result.score, isHeuristic: false };
    } catch {
      // 3. Heuristic fallback — never block on AI outage
    }

    const heuristicScore = computeHeuristicScore(msg.messageLength, msg.hasIssueRef);
    await this.writeCache(cacheKey, heuristicScore, 0.5, true, client);
    return { score: heuristicScore, isHeuristic: true };
  }

  private async readCache(
    cacheKey: string,
    client:   DatabaseClient,
  ): Promise<{ score: number; isHeuristic: boolean } | null> {
    const { rows } = await client.query<{
      quality_score:        number;
      quality_is_heuristic: boolean;
    }>(
      `SELECT quality_score, quality_is_heuristic
       FROM message_quality_cache
       WHERE message_hash = $1 AND quality_score IS NOT NULL`,
      [cacheKey],
    );
    const row = rows[0];
    if (!row) return null;
    return { score: row.quality_score, isHeuristic: row.quality_is_heuristic };
  }

  private async writeCache(
    cacheKey:    string,
    score:       number,
    confidence:  number,
    isHeuristic: boolean,
    client:      DatabaseClient,
  ): Promise<void> {
    await client.query(
      `INSERT INTO message_quality_cache
         (message_hash, quality_score, quality_confidence, quality_is_heuristic)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (message_hash) DO UPDATE SET
         quality_score        = EXCLUDED.quality_score,
         quality_confidence   = EXCLUDED.quality_confidence,
         quality_is_heuristic = EXCLUDED.quality_is_heuristic,
         updated_at           = now()`,
      [cacheKey, score, confidence, isHeuristic],
    );
  }

  private async getPromptTemplate(client: DatabaseClient): Promise<string> {
    if (this.promptTemplate !== null) return this.promptTemplate;

    const { rows } = await client.query<{ body: string }>(
      `SELECT body FROM prompt_templates WHERE key = 'message_quality' AND active = TRUE ORDER BY version DESC LIMIT 1`,
    );
    const row = rows[0];
    if (!row) throw new Error("No active 'message_quality' prompt template found");
    this.promptTemplate = row.body;
    return this.promptTemplate;
  }
}

// ---------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------

function buildCacheKey(sha: string, workspaceId: WorkspaceId): string {
  return createHash('sha256').update(`${workspaceId}:${sha}`).digest('hex');
}

function renderPrompt(template: string, message: string): string {
  return template.replace('{{message}}', message);
}

/**
 * Deterministic heuristic used when the AI provider is unavailable.
 *
 * Base: LEAST(100, messageLength / 1.2) — a 120-char message scores ~100.
 * Bonuses:
 *   +10  if messageLength > 50 (sufficient context)
 *   +10  if hasIssueRef (references a ticket or issue)
 * Result is clamped to [0, 100].
 */
export function computeHeuristicScore(
  messageLength: number,
  hasIssueRef:   boolean,
): number {
  const base    = Math.min(100, messageLength / 1.2);
  const bonus   = (messageLength > 50 ? 10 : 0) + (hasIssueRef ? 10 : 0);
  return Math.max(0, Math.min(100, Math.round(base + bonus)));
}
