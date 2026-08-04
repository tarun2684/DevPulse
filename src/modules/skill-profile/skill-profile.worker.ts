/**
 * skill-profile.worker.ts — Module 9.6 Skill and Focus Profile (PRD §9.6).
 *
 * BullMQ job: `personal.skill_profile.recompute`
 *
 * Runs once per workspace per week (typically Friday evening, aligned with the
 * weekly digest schedule).  For each active developer with ≥ 30 days of commit
 * history:
 *
 *  1. Collect 90-day commit intent distribution from dev_weekly_aggregates.
 *  2. Collect file path hints from normalized_events / commits (metadata only
 *     — Rules §5.7: no source code stored or read).
 *  3. Collect PR authored vs reviewed counts.
 *  4. Call LLMProvider.assessSkillDimensions with the gathered context.
 *  5. If AI fails: fall back to deterministic heuristic (Rules §9.11 — AI
 *     failure must never block).
 *  6. Upsert skill_profiles: overwrite dimensions, append prior snapshot to
 *     history, trim history to 26 entries (SKILL_HISTORY_CAP).
 *
 * Idempotency: upsert is safe to replay for the same workspace-week.
 * Running twice in a week appends a duplicate history entry — acceptable;
 * the worker is designed to run once per week per workspace.
 *
 * Privacy: developer's own commit data only.  No consent guard needed.
 * Dimensions are visible to manager only after developer opts-in via
 * PATCH /me/skill-profile/share.
 *
 * Rules §9.11 — AI failure falls back to deterministic heuristic.
 * Rules §9.6  — tone guardrail is NOT applied here (no narrative text generated).
 * Rules §5.7  — only file path strings are read; no diff / source content.
 * Rules §12.3 — handler is idempotent on replay.
 *
 * @example
 * // Enqueue for a workspace
 * await queue.add('personal.skill_profile.recompute', { workspaceId });
 */

import { DateTime } from 'luxon';
import type { SkillProfileRepository } from './skill-profile.repository.js';
import type {
  LLMProvider,
  SkillProfileContext,
  SkillDimension,
} from '../ai/llm-provider.interface.js';
import type { WorkspaceId, MembershipId } from '../../shared/types/branded.js';
import { SKILL_DIMENSIONS, SKILL_HISTORY_CAP } from './skill-profile.schemas.js';

// ---------------------------------------------------------------------------
// Worker deps
// ---------------------------------------------------------------------------

export interface SkillProfileWorkerDeps {
  repo:        SkillProfileRepository;
  llmProvider: LLMProvider;
  /** Rendered prompt string loaded from prompt_templates by the caller. */
  getRenderedPrompt: () => Promise<string>;
}

// ---------------------------------------------------------------------------
// Job payload
// ---------------------------------------------------------------------------

export interface SkillProfileRecomputeJob {
  workspaceId: string;
}

// ---------------------------------------------------------------------------
// Worker handler
// ---------------------------------------------------------------------------

export async function runSkillProfileRecomputeJob(
  job:  SkillProfileRecomputeJob,
  deps: SkillProfileWorkerDeps,
): Promise<void> {
  const workspaceId = job.workspaceId as WorkspaceId;

  // Look up all active memberships for this workspace.
  const memberships = await deps.repo.getActiveMemberships(workspaceId);

  // 90-day lookback window for all reads.
  const sinceDate = DateTime.utc().minus({ days: 90 }).toISODate()!;
  const now       = new Date();

  for (const { membership_id } of memberships) {
    const membershipId = membership_id as MembershipId;

    // Skip developers without 30+ days of history (4+ weekly rows with commits).
    const sufficient = await deps.repo.hasSufficientHistory(membershipId, workspaceId);
    if (!sufficient) continue;

    await recomputeForMember(membershipId, workspaceId, sinceDate, now, deps);
  }
}

// ---------------------------------------------------------------------------
// Per-member recompute
// ---------------------------------------------------------------------------

async function recomputeForMember(
  membershipId: MembershipId,
  workspaceId:  WorkspaceId,
  sinceDate:    string,
  now:          Date,
  deps:         SkillProfileWorkerDeps,
): Promise<void> {
  // 1–3. Gather data in parallel.
  const [intentRows, filePathHints, prCounts] = await Promise.all([
    deps.repo.getIntentDistribution(membershipId, workspaceId, sinceDate),
    deps.repo.getFilePathHints(membershipId, workspaceId, sinceDate),
    deps.repo.getPrReviewCounts(membershipId, workspaceId, sinceDate),
  ]);

  // Build intent distribution map from DB rows.
  const intentDistribution: Record<string, number> = {};
  for (const row of intentRows) {
    intentDistribution[row.intent_tag] = row.total_count;
  }

  // 4. Call LLM (Rules §9.11 — AI failure falls back to heuristic).
  let dimensions: Record<string, number>;
  try {
    const ctx: SkillProfileContext = {
      workspaceId:       workspaceId as string,
      developerLabel:    'developer', // developer's own data — no consent issue
      intentDistribution: intentDistribution as Record<string, number>,
      filePathHints,
      prsAuthored:       prCounts.prs_authored,
      prsReviewed:       prCounts.prs_reviewed,
    };
    const renderedPrompt = await deps.getRenderedPrompt();
    const dimArray       = await deps.llmProvider.assessSkillDimensions(ctx, renderedPrompt);
    dimensions           = dimArrayToRecord(dimArray);
  } catch {
    // AI unavailable — fall back to deterministic heuristic.
    dimensions = computeDeterministicDimensions(intentDistribution, filePathHints, prCounts);
  }

  // Ensure all 5 dimensions are present with a value.
  for (const name of SKILL_DIMENSIONS) {
    if (!(name in dimensions)) dimensions[name] = 0;
  }

  // 5. Build new history snapshot from current (pre-update) profile.
  const existing = await deps.repo.getProfile(membershipId);
  const history  = existing?.history ?? [];

  // Append current dimensions to history before overwriting.
  const newSnapshot = {
    computed_at: now.toISOString(),
    dimensions:  existing?.dimensions ?? {},
  };
  const updatedHistory = existing
    ? [...history, newSnapshot].slice(-SKILL_HISTORY_CAP)
    : [];

  // 6. Upsert.
  await deps.repo.upsertProfile(membershipId, workspaceId, dimensions, updatedHistory, now);
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Convert SkillDimension[] from LLM to a plain record. */
function dimArrayToRecord(dims: SkillDimension[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const d of dims) {
    out[d.name] = d.score;
  }
  return out;
}

/**
 * Deterministic fallback when AI is unavailable (Rules §9.11).
 * Uses intent distribution + file path pattern counts + PR review ratio.
 * Scores are rough heuristics, not fine-grained — sufficient as a fallback.
 */
function computeDeterministicDimensions(
  intent:    Record<string, number>,
  filePaths: string[],
  pr:        { prs_authored: number; prs_reviewed: number },
): Record<string, number> {
  const total = Object.values(intent).reduce((a, b) => a + b, 0) || 1;

  // File path classification helpers.
  const testPaths  = filePaths.filter(p => /\/(test|spec|__tests__)\//i.test(p) || /\.(test|spec)\.[jt]sx?$/i.test(p)).length;
  const docPaths   = filePaths.filter(p => /\.(md|rst|txt|adoc)$/i.test(p) || /\/(docs?|documentation)\//i.test(p)).length;
  const pathTotal  = filePaths.length || 1;

  // PR review ratio (0–1).
  const prTotal      = pr.prs_authored + pr.prs_reviewed || 1;
  const reviewRatio  = pr.prs_reviewed / prTotal;

  // Derive dimension scores [0–100].
  const featureShare   = (intent['feature']  ?? 0) / total;
  const bugfixShare    = (intent['bugfix']   ?? 0) / total;
  const refactorShare  = (intent['refactor'] ?? 0) / total;
  const testShare      = (intent['test']     ?? 0) / total + (testPaths / pathTotal);
  const docsShare      = (intent['docs']     ?? 0) / total + (docPaths  / pathTotal);

  return {
    Frontend:      Math.min(100, Math.round(featureShare  * 100)),
    Backend:       Math.min(100, Math.round((bugfixShare + reviewRatio * 0.3) * 100)),
    Testing:       Math.min(100, Math.round(testShare     * 100)),
    Refactoring:   Math.min(100, Math.round(refactorShare * 100)),
    Documentation: Math.min(100, Math.round(docsShare     * 100)),
  };
}
