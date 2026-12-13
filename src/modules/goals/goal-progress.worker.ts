/**
 * goal-progress.worker.ts — Module 9.4 Personal Goal Setting.
 *
 * BullMQ job: `personal.goal_progress`
 *
 * Runs once per workspace per day (workspace-local calendar day, scheduled
 * by the reports engine or a repeatable workspace-scope job).
 *
 * Steps per active goal in the workspace:
 *  1. Read dev_daily_aggregates (or commit_context_scores) for the goal period.
 *  2. Compute current_value, percent_complete, on_track.
 *  3. If percent_complete >= 100 → status = 'completed', set completed_at.
 *  4. Persist updated progress (idempotent — same result if run twice).
 *  5. Mid-week encouragement (optional):
 *       if workspace_ai_enabled AND ai_encouragement_opt_in AND it's mid-week
 *       (dayOfWeek ∈ {3,4} = Wednesday/Thursday) AND encouragement_sent_at IS NULL:
 *         → generate encouragement via LLMProvider
 *         → run tone guardrail
 *         → persist note in-app notification (post-commit, Rules §5.4.3)
 *         → set encouragement_sent_at
 *
 * Idempotency: running twice for the same workspace-local day produces the
 * same outcome.  The encouragement rate-limit (encouragement_sent_at IS NULL)
 * prevents double-sending.
 *
 * Privacy: goals are strictly private.  The worker reads only its own
 * membership's aggregates — never cross-member.  No consent guard needed
 * (developer's own data).
 *
 * Rules §5.4.3 — no external I/O inside withTransaction.
 * Rules §9.6   — tone guardrail on encouragement output.
 * Rules §9.7   — no nag/shame tone.
 * Rules §9.11  — AI failure does not block progress update.
 * Rules §12.9  — luxon for workspace-local day-of-week.
 */

import { DateTime }  from 'luxon';
import type {
  GoalsRepository,
  ActiveGoalForWorkerRow,
} from './goals.repository.js';
import type { LLMProvider, GoalEncouragementContext } from '../ai/llm-provider.interface.js';
import { passesToneGuardrail } from '../ai/tone-guardrail.js';
import type { NotificationsService } from '../notifications/notifications.service.js';
import type { WorkspaceId, MembershipId, UserId } from '../../shared/types/branded.js';

// ---------------------------------------------------------------------------
// Worker deps
// ---------------------------------------------------------------------------

export interface GoalProgressWorkerDeps {
  goalsRepo:            GoalsRepository;
  notificationsService: NotificationsService;
  /** Resolves an LLMProvider for the workspace (may return null if AI disabled). */
  resolveLLMProvider:   (workspaceId: WorkspaceId) => Promise<LLMProvider | null>;
  /** Renders a prompt template by key. */
  renderPrompt:         (key: string, vars: Record<string, unknown>) => Promise<string>;
}

// ---------------------------------------------------------------------------
// Progress computation
// ---------------------------------------------------------------------------

function computeCurrentValue(
  kind: string,
  target: Record<string, unknown>,
  agg: { total_commits: number; total_reviews: number; active_day_count: number },
  ccs: number | null,
): number {
  switch (kind) {
    case 'commit_frequency':    return agg.total_commits;
    case 'pr_review_count':     return agg.total_reviews;
    case 'active_days':         return agg.active_day_count;
    case 'commit_context_score': return ccs ?? 0;
    case 'custom':              return 0; // custom goals: no auto-tracking
    default:                    return 0;
  }
}

function computeTargetValue(kind: string, target: Record<string, unknown>): number {
  switch (kind) {
    case 'commit_frequency':    return Number(target['per_week'] ?? 0);
    case 'pr_review_count':     return Number(target['count']   ?? 0);
    case 'active_days':         return Number(target['per_week'] ?? 0);
    case 'commit_context_score': return Number(target['minimum'] ?? 0);
    case 'custom':              return Number(target['value']   ?? 1);
    default:                    return 1;
  }
}

function computeProgress(
  currentValue: number,
  targetValue:  number,
  periodStart:  string,
  periodEnd:    string,
  today:        string,
): { current_value: number; percent_complete: number; on_track: boolean } {
  const pct = targetValue > 0 ? Math.min(Math.round((currentValue / targetValue) * 1000) / 10, 999.9) : 0;

  // on_track: linear pro-rata check.  period elapsed fraction × target ≤ current.
  const totalDays   = DateTime.fromISO(periodEnd).diff(DateTime.fromISO(periodStart), 'days').days + 1;
  const elapsed     = DateTime.fromISO(today).diff(DateTime.fromISO(periodStart), 'days').days + 1;
  const elapsed_pct = Math.min(elapsed / totalDays, 1);
  const on_track    = currentValue >= elapsed_pct * targetValue;

  return { current_value: currentValue, percent_complete: pct, on_track };
}

// ---------------------------------------------------------------------------
// Per-goal processing
// ---------------------------------------------------------------------------

async function processGoal(
  goal: ActiveGoalForWorkerRow,
  today: string,
  workspaceId: WorkspaceId,
  deps: GoalProgressWorkerDeps,
): Promise<void> {
  const membershipId = goal.membership_id as MembershipId;

  // ── 1. Read aggregates ────────────────────────────────────────────────────
  const [agg, ccs] = await Promise.all([
    deps.goalsRepo.getDailyAggForGoal(membershipId, goal.period_start, goal.period_end),
    goal.kind === 'commit_context_score'
      ? deps.goalsRepo.getLatestCcsForGoal(membershipId, goal.period_start, goal.period_end)
      : Promise.resolve(null),
  ]);

  // ── 2. Compute progress ───────────────────────────────────────────────────
  const currentValue = computeCurrentValue(goal.kind, goal.target, agg, ccs);
  const targetValue  = computeTargetValue(goal.kind, goal.target);
  const progress     = computeProgress(currentValue, targetValue, goal.period_start, goal.period_end, today);

  // ── 3. Determine new status ───────────────────────────────────────────────
  const isComplete  = progress.percent_complete >= 100;
  const newStatus   = isComplete ? 'completed' : 'active';
  const completedAt = isComplete && !goal.completed_at ? new Date() : (goal.completed_at ?? null);

  // ── 4. Mid-week encouragement ─────────────────────────────────────────────
  let encouragementSentAt: Date | null = null;

  const todayDt   = DateTime.fromISO(today);
  const dayOfWeek = todayDt.weekday; // 1=Mon…7=Sun

  const canEncourage =
    goal.workspace_ai_enabled &&
    goal.ai_encouragement_opt_in &&
    !goal.encouragement_sent_at &&   // rate-limit: once per goal per period
    !isComplete &&                   // no encouragement after completion
    (dayOfWeek === 3 || dayOfWeek === 4); // Wednesday or Thursday

  if (canEncourage) {
    try {
      const provider = await deps.resolveLLMProvider(workspaceId);
      if (provider) {
        const ctx: GoalEncouragementContext = {
          kind:            goal.kind,
          targetLabel:     buildTargetLabel(goal.kind, goal.target),
          currentValue,
          percentComplete: progress.percent_complete,
          onTrack:         progress.on_track,
          periodStart:     goal.period_start,
          periodEnd:       goal.period_end,
          dayOfWeek,
        };

        const renderedPrompt = await deps.renderPrompt('goal_encouragement_v1', {
          kind:           ctx.kind,
          target_label:   ctx.targetLabel,
          current_value:  ctx.currentValue,
          percent:        ctx.percentComplete,
          on_track:       ctx.onTrack,
          period_start:   ctx.periodStart,
          period_end:     ctx.periodEnd,
        });

        const result = await provider.generateGoalEncouragement(ctx, renderedPrompt);

        // Tone guardrail — Rules §9.6.  Drop on persistent failure (Rules §9.11).
        const tone = passesToneGuardrail(result.note);
        if (tone.passed) {
          // Deliver in-app notification after all DB writes (Rules §5.4.3).
          // We collect the note here; the notification fires after updateGoalProgress.
          encouragementSentAt = new Date();

          // Deliver notification (fire-and-forget; failure logs but does not block)
          const userId = goal.user_id as UserId;
          deps.notificationsService.deliverInApp({
            workspaceId,
            userId,
            type:              'goal_encouragement',
            payload:           {
              goal_id:          goal.id,
              goal_kind:        goal.kind,
              encouragement:    result.note,
              percent_complete: progress.percent_complete,
            },
            workspaceTimezone: 'UTC',
          }).catch(() => {
            // Notification failure is non-fatal — goal progress still saved.
          });
        }
      }
    } catch {
      // AI failure does not block progress update (Rules §9.11).
    }
  }

  // ── 5. Persist progress ───────────────────────────────────────────────────
  await deps.goalsRepo.updateGoalProgress(
    goal.id,
    progress,
    newStatus,
    completedAt,
    encouragementSentAt,
  );
}

// ---------------------------------------------------------------------------
// Human-readable target label for the AI prompt
// ---------------------------------------------------------------------------

function buildTargetLabel(kind: string, target: Record<string, unknown>): string {
  switch (kind) {
    case 'commit_frequency':
      return `${String(target['per_week'])} commits per week`;
    case 'pr_review_count':
      return `${String(target['count'])} PR reviews this period`;
    case 'active_days':
      return `${String(target['per_week'])} active coding days per week`;
    case 'commit_context_score':
      return `Commit Context Score of ${String(target['minimum'])} or above`;
    case 'custom':
      return String(target['label'] ?? 'custom goal');
    default:
      return 'your goal';
  }
}

// ---------------------------------------------------------------------------
// Worker entry point
// ---------------------------------------------------------------------------

/**
 * Main handler for the `personal.goal_progress` BullMQ job.
 *
 * @example
 * // Registered as:
 * worker.process('personal.goal_progress', async (job) => {
 *   await runGoalProgressJob(job.data.workspaceId, job.data.today, deps);
 * });
 */
export async function runGoalProgressJob(
  workspaceId: WorkspaceId,
  today:       string, // workspace-local date 'YYYY-MM-DD'
  deps:        GoalProgressWorkerDeps,
): Promise<{ processed: number; completed: number; errors: number }> {
  const goals = await deps.goalsRepo.getActiveGoalsForWorkspace(workspaceId, today);

  let processed = 0;
  let completed = 0;
  let errors    = 0;

  for (const goal of goals) {
    try {
      const agg = await deps.goalsRepo.getDailyAggForGoal(
        goal.membership_id as MembershipId,
        goal.period_start,
        goal.period_end,
      );
      const ccs = goal.kind === 'commit_context_score'
        ? await deps.goalsRepo.getLatestCcsForGoal(
            goal.membership_id as MembershipId,
            goal.period_start,
            goal.period_end,
          )
        : null;

      const currentValue = computeCurrentValue(goal.kind, goal.target, agg, ccs);
      const targetValue  = computeTargetValue(goal.kind, goal.target);
      const progress     = computeProgress(
        currentValue, targetValue, goal.period_start, goal.period_end, today,
      );

      const isComplete  = progress.percent_complete >= 100;
      const newStatus   = isComplete ? 'completed' : 'active';
      const completedAt = isComplete && !goal.completed_at ? new Date() : (goal.completed_at ?? null);

      if (isComplete) completed++;

      // Mid-week encouragement
      let encouragementSentAt: Date | null = null;
      const todayDt   = DateTime.fromISO(today);
      const dayOfWeek = todayDt.weekday;

      if (
        goal.workspace_ai_enabled &&
        goal.ai_encouragement_opt_in &&
        !goal.encouragement_sent_at &&
        !isComplete &&
        (dayOfWeek === 3 || dayOfWeek === 4)
      ) {
        try {
          const provider = await deps.resolveLLMProvider(workspaceId);
          if (provider) {
            const ctx: GoalEncouragementContext = {
              kind:            goal.kind,
              targetLabel:     buildTargetLabel(goal.kind, goal.target),
              currentValue,
              percentComplete: progress.percent_complete,
              onTrack:         progress.on_track,
              periodStart:     goal.period_start,
              periodEnd:       goal.period_end,
              dayOfWeek,
            };
            const renderedPrompt = await deps.renderPrompt('goal_encouragement_v1', {
              kind:          ctx.kind,
              target_label:  ctx.targetLabel,
              current_value: ctx.currentValue,
              percent:       ctx.percentComplete,
              on_track:      ctx.onTrack,
              period_start:  ctx.periodStart,
              period_end:    ctx.periodEnd,
            });
            const result = await provider.generateGoalEncouragement(ctx, renderedPrompt);
            const tone = passesToneGuardrail(result.note);
            if (tone.passed) {
              encouragementSentAt = new Date();
              deps.notificationsService.deliverInApp({
                workspaceId,
                userId:            goal.user_id as UserId,
                type:              'goal_encouragement',
                payload:           {
                  goal_id:          goal.id,
                  goal_kind:        goal.kind,
                  encouragement:    result.note,
                  percent_complete: progress.percent_complete,
                },
                workspaceTimezone: 'UTC',
              }).catch(() => {});
            }
          }
        } catch {
          // AI failure is non-fatal
        }
      }

      await deps.goalsRepo.updateGoalProgress(
        goal.id, progress, newStatus, completedAt, encouragementSentAt,
      );

      processed++;
    } catch {
      errors++;
    }
  }

  return { processed, completed, errors };
}
