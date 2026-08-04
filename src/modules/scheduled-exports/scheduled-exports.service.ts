/**
 * scheduled-exports.service.ts — Module 13.3 Scheduled Export orchestration.
 *
 * Responsibilities:
 *   createScheduledExport  — plan gate, compute next_run_at, INSERT + audit in tx
 *   listScheduledExports   — repo list, serialize response
 *   updateScheduledExport  — find existing, merge fields, recompute next_run_at if
 *                            frequency changed, UPDATE + audit in tx
 *   deleteScheduledExport  — audit + DELETE in tx
 *
 * Plan gating: scheduledCsvExport capability (Growth only).
 * The gate is checked at create/update time. The worker re-checks at run time
 * and SKIPS (never deactivates) if the workspace has downgraded — "hidden, not
 * broken" principle (PRD §12.2 / §12.3).
 *
 * next_run_at computation:
 *   weekly  → next Monday 09:00 in workspace timezone
 *   monthly → 1st of next month 09:00 in workspace timezone
 * If today IS that target day and it is before 09:00, the first run is today.
 *
 * recipient_email is NOT validated as a DevPulse user — admins may send to
 * external stakeholders. The audit log captures the email for security review.
 *
 * Rules:
 * §4.7.1  — audit written in the same transaction as the action.
 * §5.4.1  — atomic writes via withTransaction.
 * §5.4.3  — no external I/O inside a transaction.
 * §8.4.8  — plan-limit errors return FEATURE_NOT_IN_PLAN.
 */

import type { DatabaseTransaction }    from '../../shared/db/types.js';
import type { WorkspaceId, UserId }    from '../../shared/types/branded.js';
import type { PlanResolver }           from '../../shared/billing/plan-limits.js';
import { AppError }                    from '../../shared/errors/codes.js';
import { getCapabilities }             from '../billing/plans.js';
import type { AuditRepository }        from '../audit/audit.repository.js';
import { AuditActionType }             from '../audit/types.js';
import type {
  ScheduledExportsRepository,
  ScheduledExportRow,
  ScheduledExportId,
} from './scheduled-exports.repository.js';
import type {
  CreateScheduledExportRequest,
  UpdateScheduledExportRequest,
  ScheduledExportResponse,
  ScheduledExportsListResponse,
  ScheduledExportKind,
  ScheduledExportFrequency,
  ScheduledExportScope,
} from './scheduled-exports.schemas.js';

// ── Types ─────────────────────────────────────────────────────────────────────

export interface ScheduledExportsServiceDeps {
  scheduledExportsRepo: ScheduledExportsRepository;
  auditRepo:            AuditRepository;
  planResolver:         PlanResolver;
  withTransaction:      <T>(fn: (tx: DatabaseTransaction) => Promise<T>) => Promise<T>;
  /** Returns workspace timezone string e.g. "America/New_York". */
  getWorkspaceTimezone: (workspaceId: WorkspaceId) => Promise<string>;
  logger: {
    info:  (m: string, ctx?: object) => void;
    warn:  (m: string, ctx?: object) => void;
    error: (m: string, ctx?: object) => void;
  };
}

// ── Plan gate ─────────────────────────────────────────────────────────────────

async function assertScheduledCsvExportCapability(
  planResolver: PlanResolver,
  workspaceId:  WorkspaceId,
): Promise<void> {
  const plan = await planResolver.resolvePlan(workspaceId);
  const caps = getCapabilities(plan);
  if (!caps.scheduledCsvExport) {
    throw new AppError('FEATURE_NOT_IN_PLAN', {
      requiredCapability: 'scheduledCsvExport',
      currentPlan:        plan,
      upgradeTo:          'growth',
    });
  }
}

// ── next_run_at computation ───────────────────────────────────────────────────

/**
 * Computes the next scheduled run timestamp for a given frequency.
 *
 * weekly  → next Monday 09:00 in workspace TZ
 *           (if today is Monday and before 09:00 → today at 09:00)
 * monthly → 1st of next month 09:00 in workspace TZ
 *           (if today is the 1st and before 09:00 → today at 09:00)
 *
 * Uses the Intl.DateTimeFormat API to avoid a full TZ library dependency.
 * For production accuracy a workspace with an unusual TZ should be verified,
 * but Intl is sufficient for ISO TZ identifiers.
 */
export function computeNextRunAt(
  frequency: ScheduledExportFrequency,
  workspaceTz: string,
  now: Date = new Date(),
): Date {
  // Work in the workspace TZ by formatting/parsing
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone:  workspaceTz,
    year:      'numeric',
    month:     '2-digit',
    day:       '2-digit',
    hour:      '2-digit',
    minute:    '2-digit',
    hour12:    false,
  });

  const parts = fmt.formatToParts(now);
  const get   = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);

  const year  = get('year');
  const month = get('month'); // 1-based
  const day   = get('day');
  const hour  = get('hour');
  const minute = get('minute');

  if (frequency === 'weekly') {
    // getDay() uses UTC; we need the day-of-week in workspace TZ
    const tzDate   = new Date(now.toLocaleString('en-US', { timeZone: workspaceTz }));
    const dowLocal = tzDate.getDay(); // 0=Sun,1=Mon,...,6=Sat
    const daysUntilMonday = dowLocal === 1 && (hour < 9 || (hour === 9 && minute === 0))
      ? 0                          // today is Monday before 09:00
      : ((8 - dowLocal) % 7) || 7; // next Monday

    const target = new Date(now);
    target.setDate(now.getDate() + daysUntilMonday);

    // Build "YYYY-MM-DD 09:00:00" in workspace TZ → convert to UTC
    const targetStr = `${year}-${String(month).padStart(2, '0')}-${String(
      Number(day) + daysUntilMonday,
    ).padStart(2, '0')}T09:00:00`;
    return new Date(new Date(targetStr + '+00:00').toLocaleString('en-US', { timeZone: 'UTC' }));
  }

  // monthly: 1st of next month 09:00 (or today if today is the 1st and before 09:00)
  const isFirstAndBefore9 = day === 1 && (hour < 9 || (hour === 9 && minute === 0));
  let targetYear  = year;
  let targetMonth = month;

  if (!isFirstAndBefore9) {
    targetMonth += 1;
    if (targetMonth > 12) {
      targetMonth = 1;
      targetYear += 1;
    }
  }

  const dateStr = `${targetYear}-${String(targetMonth).padStart(2, '0')}-01T09:00:00`;
  // Parse as workspace-local time then convert to UTC
  const localDate = new Date(dateStr);
  const utcOffset = (localDate.getTime() - new Date(localDate.toLocaleString('en-US', { timeZone: workspaceTz })).getTime());
  return new Date(localDate.getTime() + utcOffset);
}

// ── Serializer ────────────────────────────────────────────────────────────────

function serializeRow(row: ScheduledExportRow): ScheduledExportResponse {
  return {
    id:              row.id,
    workspaceId:     row.workspace_id,
    createdByUserId: row.created_by_user_id,
    kind:            row.kind,
    recipientEmail:  row.recipient_email,
    frequency:       row.frequency,
    scope:           row.scope,
    active:          row.active,
    nextRunAt:       row.next_run_at.toISOString(),
    lastRunAt:       row.last_run_at?.toISOString() ?? null,
    lastRunStatus:   row.last_run_status,
    createdAt:       row.created_at.toISOString(),
    updatedAt:       row.updated_at.toISOString(),
  };
}

// ── Service ───────────────────────────────────────────────────────────────────

export class ScheduledExportsService {
  constructor(private readonly deps: ScheduledExportsServiceDeps) {}

  /**
   * Creates a new scheduled export configuration.
   *
   * 1. Plan gate: scheduledCsvExport must be true (Growth only).
   * 2. Compute initial next_run_at from frequency + workspace TZ.
   * 3. INSERT row + write audit in same transaction.
   * 4. Returns the created row.
   *
   * Audit captures recipient_email in new_state for security review — an
   * external email is an explicit data-sharing decision by the admin.
   */
  async createScheduledExport(
    workspaceId: WorkspaceId,
    actorId:     UserId,
    body:        CreateScheduledExportRequest,
  ): Promise<ScheduledExportResponse> {
    await assertScheduledCsvExportCapability(this.deps.planResolver, workspaceId);

    const tz         = await this.deps.getWorkspaceTimezone(workspaceId);
    const nextRunAt  = computeNextRunAt(body.frequency, tz);

    return this.deps.withTransaction(async (tx) => {
      const row = await this.deps.scheduledExportsRepo.insert(tx, {
        workspace_id:       workspaceId,
        created_by_user_id: actorId,
        kind:               body.kind,
        recipient_email:    body.recipientEmail,
        frequency:          body.frequency,
        scope:              body.scope,
        next_run_at:        nextRunAt,
      });

      await this.deps.auditRepo.insert(tx, {
        workspace_id:  workspaceId,
        actor_user_id: actorId,
        action_type:   AuditActionType.SCHEDULED_EXPORT_CREATED,
        target_type:   'scheduled_export',
        target_id:     row.id,
        prior_state:   null,
        new_state:     {
          kind:           row.kind,
          frequency:      row.frequency,
          recipient_email: row.recipient_email, // captured for security audit
          next_run_at:    row.next_run_at.toISOString(),
        },
      });

      return serializeRow(row);
    });
  }

  /** Returns all scheduled exports for the workspace (active + inactive). */
  async listScheduledExports(workspaceId: WorkspaceId): Promise<ScheduledExportsListResponse> {
    const rows = await this.deps.scheduledExportsRepo.listForWorkspace(workspaceId);
    return {
      workspaceId,
      items: rows.map(serializeRow),
    };
  }

  /**
   * Applies a partial PATCH to a scheduled export.
   *
   * - Merges incoming fields with existing row values.
   * - Recomputes next_run_at when frequency changes.
   * - Writes audit log with prior_state/new_state diff.
   * - Admin only (enforced in controller).
   */
  async updateScheduledExport(
    id:          ScheduledExportId,
    workspaceId: WorkspaceId,
    actorId:     UserId,
    patch:       UpdateScheduledExportRequest,
  ): Promise<ScheduledExportResponse> {
    const existing = await this.deps.scheduledExportsRepo.findByIdAndWorkspace(id, workspaceId);
    if (!existing) {
      throw new AppError('SCHEDULED_EXPORT_NOT_FOUND');
    }

    // If kind changes, scope must be provided and consistent (Zod already validates
    // when both are present; here we guard against kind-only change with stale scope)
    const newKind      = patch.kind      ?? existing.kind;
    const newFrequency = patch.frequency ?? existing.frequency;
    const newScope     = patch.scope     ?? existing.scope;

    if (patch.kind !== undefined && patch.scope === undefined) {
      // kind changed but scope wasn't updated — check it still matches
      if (existing.scope.kind !== newKind) {
        throw new AppError('SCHEDULED_EXPORT_KIND_NOT_ALLOWED', {
          detail: 'When changing kind, scope.kind must also be updated to match.',
        });
      }
    }

    // Recompute next_run_at if frequency changed and export is still active
    const isActive    = patch.active ?? existing.active;
    const tz          = await this.deps.getWorkspaceTimezone(workspaceId);
    const newNextRunAt = patch.frequency !== undefined && patch.frequency !== existing.frequency && isActive
      ? computeNextRunAt(newFrequency, tz)
      : existing.next_run_at;

    return this.deps.withTransaction(async (tx) => {
      const updated = await this.deps.scheduledExportsRepo.update(tx, id, workspaceId, {
        recipient_email: patch.recipientEmail ?? existing.recipient_email,
        frequency:       newFrequency,
        kind:            newKind,
        scope:           newScope,
        active:          isActive,
        next_run_at:     newNextRunAt,
      });

      if (!updated) throw new AppError('SCHEDULED_EXPORT_NOT_FOUND');

      await this.deps.auditRepo.insert(tx, {
        workspace_id:  workspaceId,
        actor_user_id: actorId,
        action_type:   AuditActionType.SCHEDULED_EXPORT_UPDATED,
        target_type:   'scheduled_export',
        target_id:     id,
        prior_state:   {
          kind:            existing.kind,
          frequency:       existing.frequency,
          recipient_email: existing.recipient_email,
          active:          existing.active,
        },
        new_state: {
          kind:            updated.kind,
          frequency:       updated.frequency,
          recipient_email: updated.recipient_email,
          active:          updated.active,
          next_run_at:     updated.next_run_at.toISOString(),
        },
      });

      return serializeRow(updated);
    });
  }

  /**
   * Hard-deletes a scheduled export.
   * Audit written inside the same transaction as the delete.
   */
  async deleteScheduledExport(
    id:          ScheduledExportId,
    workspaceId: WorkspaceId,
    actorId:     UserId,
  ): Promise<void> {
    const existing = await this.deps.scheduledExportsRepo.findByIdAndWorkspace(id, workspaceId);
    if (!existing) {
      throw new AppError('SCHEDULED_EXPORT_NOT_FOUND');
    }

    await this.deps.withTransaction(async (tx) => {
      await this.deps.auditRepo.insert(tx, {
        workspace_id:  workspaceId,
        actor_user_id: actorId,
        action_type:   AuditActionType.SCHEDULED_EXPORT_DELETED,
        target_type:   'scheduled_export',
        target_id:     id,
        prior_state:   {
          kind:            existing.kind,
          frequency:       existing.frequency,
          recipient_email: existing.recipient_email,
          active:          existing.active,
        },
        new_state: null,
      });

      await this.deps.scheduledExportsRepo.deleteById(tx, id, workspaceId);
    });
  }
}
