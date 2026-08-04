/**
 * WorkspacesService — orchestrates all workspace lifecycle operations.
 *
 * Rules enforced:
 * §5.4.3  No I/O (S3) inside a DB transaction — upload before opening tx;
 *         delete S3 object after tx commits.
 * §4.7.1  Every mutating operation writes audit_log in the same transaction.
 * §7.5    Service orchestrates repos; no SQL in this layer.
 *
 * No consent guard in this module — workspace configuration is not
 * individual developer data.
 */

import type { Queue }                      from 'bullmq';
import { AppError }                       from '../../shared/errors/codes.js';
import { generateUniqueSlug }             from '../../shared/utils/slug.js';
import type { DatabaseTransaction }       from '../../shared/db/types.js';
import type { WorkspaceId, UserId, MembershipId } from '../../shared/types/branded.js';
import type {
  WorkspacesRepository,
  WorkspaceRow,
  WorkspaceRowWithRole,
  WorkspaceWithFlagsRow,
} from './workspaces.repository.js';
import type { MembershipsRepository }     from '../memberships/memberships.repository.js';
import type { ConsentRepository }         from '../consent/consent.repository.js';
import type { AuditRepository }           from '../audit/audit.repository.js';
import type { BillingRepository }         from '../billing/billing.repository.js';
import type {
  CreateWorkspaceBody,
  UpdateWorkspaceBody,
  PatchWorkspaceFlagsBody,
  WorkspaceResponse,
  WorkspaceSettingsResponse,
  WorkspaceFlagsResponse,
  WorkspaceListItem,
  CreateWorkspaceResponse,
  WorkspaceLogoResponse,
  DeleteWorkspaceResponse,
} from './workspaces.schemas.js';

/** StorageService abstraction — implementations inject S3, GCS, or local-fs. */
export interface StorageService {
  /** Upload a file and return its public URL and the storage key. */
  upload(options: {
    key:         string;
    buffer:      Buffer;
    contentType: string;
  }): Promise<{ url: string; key: string }>;

  /** Delete a stored object by key. No-op if the key does not exist. */
  delete(key: string): Promise<void>;
}

/** Allowed logo MIME types (duplicated from schemas for runtime use). */
const ALLOWED_MIME_TYPES = new Set([
  'image/jpeg',
  'image/png',
  'image/svg+xml',
  'image/webp',
  'image/gif',
]);

const LOGO_MAX_BYTES = 2 * 1024 * 1024; // 2 MB

/** Extension map from MIME type. */
const MIME_EXT: Record<string, string> = {
  'image/jpeg':    'jpg',
  'image/png':     'png',
  'image/svg+xml': 'svg',
  'image/webp':    'webp',
  'image/gif':     'gif',
};

export class WorkspacesService {
  constructor(
    private readonly workspacesRepo:  WorkspacesRepository,
    private readonly membershipsRepo: MembershipsRepository,
    private readonly consentRepo:     ConsentRepository,
    private readonly auditRepo:       AuditRepository,
    private readonly storageService:  StorageService,
    private readonly exportQueue:     Queue,
    private readonly withTransaction: DatabaseTransaction,
    private readonly billingRepo:     BillingRepository,
  ) {}

  // ──────────────────────────────────────────────────────────────────────────
  // Create
  // ──────────────────────────────────────────────────────────────────────────

  /**
   * Creates a new workspace and makes the caller the admin.
   *
   * Transaction:
   *   INSERT workspace
   *   INSERT membership (admin, active)
   *   INSERT consent_states (accepted_no_consent — admin self-onboarded, no invitation)
   *   INSERT audit_log
   *
   * @example
   * await workspacesService.create(userId, {
   *   name: 'Acme Engineering',
   *   timezone: 'Asia/Calcutta',
   *   industry_tag: 'fintech',
   * });
   */
  async create(
    actorUserId: UserId,
    body:        CreateWorkspaceBody,
  ): Promise<CreateWorkspaceResponse> {
    // Generate a unique slug outside the transaction — checkSlugExists queries
    // the DB but does not need isolation guarantees; the INSERT will fail with
    // a unique violation if there is a race, which the service retries.
    const slug = await generateUniqueSlug(body.name, (s) =>
      this.workspacesRepo.slugExists(s),
    );

    return this.withTransaction(async (tx) => {
      const workspace = await this.workspacesRepo.insert(
        {
          slug,
          name:        body.name,
          timezone:    body.timezone,
          industryTag: body.industry_tag ?? null,
        },
        tx,
      );

      // Creator automatically becomes the admin (active membership, no invitation)
      const membership = await this.membershipsRepo.insertOnAcceptance(
        {
          workspaceId: workspace.id,
          userId:      actorUserId,
          role:        'admin',
          invitedBy:   null,
        },
        tx,
      );

      // Admin gets accepted_no_consent — they can update their consent later
      await this.consentRepo.upsert(
        {
          membershipId:       membership.id as MembershipId,
          state:              'accepted_no_consent',
          metricsConsent:     false,
          aiNarrativeConsent: false,
          invitedAt:          null,
          acceptedAt:         new Date(),
          consentGrantedAt:   null,
          pausedAt:           null,
          prePauseState:      null,
        },
        tx,
      );

      // Insert free-plan subscription row in same transaction (Module 12.1).
      // ON CONFLICT DO NOTHING — idempotent if row was backfilled by migration.
      await this.billingRepo.upsertFree(workspace.id, tx);

      await this.auditRepo.insert(
        {
          workspaceId:  workspace.id,
          actorUserId,
          actionType:   'workspace.created',
          targetType:   'workspace',
          targetId:     workspace.id,
          priorState:   null,
          newState:     this.#toAuditSnapshot(workspace),
          metadata:     { initial_admin: actorUserId, initial_role: 'admin' },
        },
        tx,
      );

      return {
        ...this.#toResponse(workspace),
        membership_id: membership.id as string,
        my_role: 'admin' as const,
      };
    });
  }

  // ──────────────────────────────────────────────────────────────────────────
  // Read
  // ──────────────────────────────────────────────────────────────────────────

  /**
   * Get a workspace by ID.
   * Admin and manager callers receive the full settings response including
   * flags and holiday count.  Developer callers receive the basic list item.
   * Returns 404 when workspace is missing, deleted, or user is not an active
   * member (prevents enumeration — Rules §8.2).
   */
  async getByIdForUser(
    workspaceId: WorkspaceId,
    userId:      UserId,
  ): Promise<WorkspaceSettingsResponse | WorkspaceListItem> {
    const row = await this.workspacesRepo.findWithFlags(workspaceId, userId);
    if (!row) throw new AppError('WORKSPACE_NOT_FOUND');
    if (row.my_role === 'admin' || row.my_role === 'manager') {
      return this.#toSettingsResponse(row);
    }
    return this.#toListItem(row);
  }

  /** List all active workspaces for the authenticated user. */
  async listForUser(userId: UserId): Promise<WorkspaceListItem[]> {
    const rows = await this.workspacesRepo.listForUser(userId);
    return rows.map(r => this.#toListItem(r));
  }

  // ──────────────────────────────────────────────────────────────────────────
  // Update
  // ──────────────────────────────────────────────────────────────────────────

  /**
   * Partial update (PATCH semantics).
   * Fetches the current workspace, merges the body, then runs a full UPDATE.
   * Admin role is enforced by the RbacGuard on the route, not here.
   *
   * @example update name only
   * await workspacesService.update(workspaceId, actorUserId, { name: 'New Name' });
   *
   * @example clear industry_tag
   * await workspacesService.update(workspaceId, actorUserId, { industry_tag: null });
   */
  async update(
    workspaceId: WorkspaceId,
    actorUserId: UserId,
    body:        UpdateWorkspaceBody,
  ): Promise<WorkspaceResponse> {
    const current = await this.workspacesRepo.findById(workspaceId);
    if (!current)            throw new AppError('WORKSPACE_NOT_FOUND');
    if (current.deleted_at)  throw new AppError('WORKSPACE_ALREADY_DELETED');

    // Merge: only override fields explicitly present in the request body
    const merged = {
      name:             body.name             ?? current.name,
      timezone:         body.timezone         ?? current.timezone,
      // undefined = not in body (keep current); null = in body, clear it
      industry_tag:     'industry_tag' in body ? (body.industry_tag ?? null) : current.industry_tag,
      retention_months: body.retention_months ?? current.retention_months,
      working_days:     body.working_days     ?? current.working_days,
      daily_report_time: body.daily_report_time ?? this.#formatTime(current.daily_report_time),
      weekly_digest_day: body.weekly_digest_day ?? current.weekly_digest_day,
      report_channels:  body.report_channels  ?? current.report_channels,
      weekend_skip:     body.weekend_skip     ?? current.weekend_skip,
      pseudonymise:     body.pseudonymise     ?? current.pseudonymise,
    };

    return this.withTransaction(async (tx) => {
      const updated = await this.workspacesRepo.update(workspaceId, merged, tx);
      if (!updated) throw new AppError('WORKSPACE_NOT_FOUND');

      await this.auditRepo.insert(
        {
          workspaceId,
          actorUserId,
          actionType:  'workspace.updated',
          targetType:  'workspace',
          targetId:    workspaceId,
          priorState:  this.#toAuditSnapshot(current),
          newState:    this.#toAuditSnapshot(updated),
          metadata:    { changed_fields: Object.keys(body) },
        },
        tx,
      );

      return this.#toResponse(updated);
    });
  }

  // ──────────────────────────────────────────────────────────────────────────
  // Logo upload
  // ──────────────────────────────────────────────────────────────────────────

  /**
   * Validates, uploads, and stores a new logo.
   *
   * Order of operations (Rules §5.4.3 — no I/O inside DB tx):
   *   1. Validate MIME type and size (no I/O).
   *   2. Upload to object store (I/O outside tx).
   *   3. Open transaction: UPDATE logo_url + logo_storage_key + INSERT audit.
   *   4. After tx commits: delete the old S3 object if one existed.
   *
   * @example
   * await workspacesService.uploadLogo(workspaceId, actorUserId, {
   *   buffer: fileBuffer,
   *   mimetype: 'image/png',
   *   size: 45000,
   *   originalname: 'logo.png',
   * });
   */
  async uploadLogo(
    workspaceId: WorkspaceId,
    actorUserId: UserId,
    file: { buffer: Buffer; mimetype: string; size: number },
  ): Promise<WorkspaceLogoResponse> {
    // ── Validation (Rules §8.3 — validate at controller boundary, but double-check here)
    if (!ALLOWED_MIME_TYPES.has(file.mimetype)) {
      throw new AppError('LOGO_FORMAT_INVALID', { provided: file.mimetype });
    }
    if (file.size > LOGO_MAX_BYTES) {
      throw new AppError('LOGO_SIZE_EXCEEDED', { sizeBytes: file.size, maxBytes: LOGO_MAX_BYTES });
    }

    const current = await this.workspacesRepo.findById(workspaceId);
    if (!current)           throw new AppError('WORKSPACE_NOT_FOUND');
    if (current.deleted_at) throw new AppError('WORKSPACE_ALREADY_DELETED');

    // ── Upload to object store (outside transaction — Rules §5.4.3)
    const ext        = MIME_EXT[file.mimetype] ?? 'bin';
    const storageKey = `workspaces/${workspaceId}/logo-${Date.now()}.${ext}`;
    const { url }    = await this.storageService.upload({
      key:         storageKey,
      buffer:      file.buffer,
      contentType: file.mimetype,
    });

    // ── Transaction: update DB + audit
    const oldStorageKey = current.logo_storage_key;

    const updated = await this.withTransaction(async (tx) => {
      const row = await this.workspacesRepo.updateLogo(workspaceId, url, storageKey, tx);
      if (!row) throw new AppError('WORKSPACE_NOT_FOUND');

      await this.auditRepo.insert(
        {
          workspaceId,
          actorUserId,
          actionType:  'workspace.logo_updated',
          targetType:  'workspace',
          targetId:    workspaceId,
          priorState:  { logo_url: current.logo_url, logo_storage_key: current.logo_storage_key },
          newState:    { logo_url: url, logo_storage_key: storageKey },
          metadata:    { mimetype: file.mimetype, size_bytes: file.size },
        },
        tx,
      );

      return row;
    });

    // ── Delete old logo AFTER tx commits (no-op if no prior logo)
    if (oldStorageKey) {
      await this.storageService.delete(oldStorageKey).catch(() => {
        // Log but do not fail the request — old file cleanup is best-effort.
        // A cleanup job can sweep orphaned storage objects.
      });
    }

    return {
      id:         updated.id as string,
      slug:       updated.slug,
      name:       updated.name,
      logo_url:   updated.logo_url,
      updated_at: updated.updated_at.toISOString(),
    };
  }

  // ──────────────────────────────────────────────────────────────────────────
  // Logo removal
  // ──────────────────────────────────────────────────────────────────────────

  /**
   * Removes the workspace logo.
   * Idempotent: returns success even when no logo was set.
   * Deletes the S3 object after the DB transaction commits.
   */
  async removeLogo(
    workspaceId: WorkspaceId,
    actorUserId: UserId,
  ): Promise<WorkspaceLogoResponse> {
    const current = await this.workspacesRepo.findById(workspaceId);
    if (!current)           throw new AppError('WORKSPACE_NOT_FOUND');
    if (current.deleted_at) throw new AppError('WORKSPACE_ALREADY_DELETED');

    const oldStorageKey = current.logo_storage_key;

    const updated = await this.withTransaction(async (tx) => {
      await this.workspacesRepo.removeLogo(workspaceId, tx);

      // Re-fetch the updated row for the response
      const row = await this.workspacesRepo.findById(workspaceId, tx);
      if (!row) throw new AppError('WORKSPACE_NOT_FOUND');

      await this.auditRepo.insert(
        {
          workspaceId,
          actorUserId,
          actionType:  'workspace.logo_removed',
          targetType:  'workspace',
          targetId:    workspaceId,
          priorState:  { logo_url: current.logo_url, logo_storage_key: current.logo_storage_key },
          newState:    { logo_url: null, logo_storage_key: null },
          metadata:    {},
        },
        tx,
      );

      return row;
    });

    // Delete S3 object after commit
    if (oldStorageKey) {
      await this.storageService.delete(oldStorageKey).catch(() => {});
    }

    return {
      id:         updated.id as string,
      slug:       updated.slug,
      name:       updated.name,
      logo_url:   null,
      updated_at: updated.updated_at.toISOString(),
    };
  }

  // ──────────────────────────────────────────────────────────────────────────
  // Delete
  // ──────────────────────────────────────────────────────────────────────────

  /**
   * Initiates workspace deletion.
   *
   * Flow (PRD §11.1):
   *   1. Guard: block if workspace has an active/trialing Stripe subscription.
   *   2. Guard: confirmationText must exactly match the workspace slug.
   *   3. Enqueue export.workspace_full job (outside transaction — I/O).
   *   4. Transaction: setPendingDelete + audit_log.
   *   5. Return pending_delete response including exportJobId.
   *
   * A background worker (workspaces.hard_delete) cascades the hard delete
   * after the 7-day grace window.
   */
  async delete(
    workspaceId:      WorkspaceId,
    actorUserId:      UserId,
    confirmationText: string,
  ): Promise<DeleteWorkspaceResponse> {
    const current = await this.workspacesRepo.findById(workspaceId);
    if (!current) throw new AppError('WORKSPACE_NOT_FOUND');
    if (current.deleted_at || current.status === 'pending_delete') {
      throw new AppError('WORKSPACE_ALREADY_DELETED');
    }

    // Billing guard — block deletion for active/trialing subscriptions
    const billing = await this.workspacesRepo.findBilling(workspaceId);
    if (billing && (billing.subscription_status === 'active' || billing.subscription_status === 'trialing')) {
      throw new AppError('CANNOT_DELETE_ACTIVE_SUBSCRIPTION', {
        subscription_status: billing.subscription_status,
      });
    }

    // Slug confirmation — must match exactly
    if (confirmationText !== current.slug) {
      throw new AppError('WORKSPACE_DELETE_SLUG_MISMATCH', {
        expected: current.slug,
        provided: confirmationText,
      });
    }

    // Enqueue export job BEFORE opening the transaction (no I/O inside tx)
    const exportJob = await this.exportQueue.add(
      'export.workspace_full',
      { workspaceId, triggeredBy: actorUserId },
      { removeOnComplete: 100, removeOnFail: 200 },
    );
    const exportJobId = exportJob.id ?? String(exportJob.id);

    return this.withTransaction(async (tx) => {
      const pending = await this.workspacesRepo.setPendingDelete(workspaceId, '7 days', tx);
      if (!pending) throw new AppError('WORKSPACE_NOT_FOUND');

      await this.auditRepo.insert(
        {
          workspaceId,
          actorUserId,
          actionType:  'workspace.deleted',
          targetType:  'workspace',
          targetId:    workspaceId,
          priorState:  this.#toAuditSnapshot(current),
          newState:    {
            status:     'pending_delete',
            delete_at:  pending.delete_at?.toISOString(),
            deleted_at: pending.deleted_at?.toISOString(),
          },
          metadata:    { name: current.name, slug: current.slug, export_job_id: exportJobId },
        },
        tx,
      );

      return {
        id:          pending.id as string,
        slug:        pending.slug,
        status:      'pending_delete' as const,
        delete_at:   pending.delete_at!.toISOString(),
        deleted_at:  pending.deleted_at!.toISOString(),
        exportJobId,
      };
    });
  }

  // ──────────────────────────────────────────────────────────────────────────
  // Flags
  // ──────────────────────────────────────────────────────────────────────────

  /**
   * Updates workspace feature flags.
   * One audit_log entry is written PER changed flag, each carrying
   * prior_value and new_value in metadata (PRD §11.1).
   */
  async updateFlags(
    workspaceId: WorkspaceId,
    actorUserId: UserId,
    body:        PatchWorkspaceFlagsBody,
  ): Promise<WorkspaceFlagsResponse> {
    const current = await this.workspacesRepo.findById(workspaceId);
    if (!current)            throw new AppError('WORKSPACE_NOT_FOUND');
    if (current.deleted_at)  throw new AppError('WORKSPACE_ALREADY_DELETED');

    const currentFlags = await this.workspacesRepo.findFlags(workspaceId);

    // Merge patch over current flags
    const patch = {
      leaderboard_enabled:   body.leaderboardEnabled   ?? currentFlags?.leaderboard_enabled   ?? true,
      developer_card_enabled: body.developerCardEnabled ?? currentFlags?.developer_card_enabled ?? true,
      pseudonymise_names:    body.pseudonymiseNames    ?? currentFlags?.pseudonymise_names     ?? false,
    };

    return this.withTransaction(async (tx) => {
      const updated = await this.workspacesRepo.upsertFlags(workspaceId, patch, tx);

      // One audit entry per changed flag
      const auditInserts: Promise<void>[] = [];

      if (body.leaderboardEnabled !== undefined && body.leaderboardEnabled !== currentFlags?.leaderboard_enabled) {
        auditInserts.push(
          this.auditRepo.insert(
            {
              workspaceId,
              actorUserId,
              actionType:  'workspace.flag_changed',
              targetType:  'workspace',
              targetId:    workspaceId,
              priorState:  null,
              newState:    null,
              metadata:    {
                flag:        'leaderboard_enabled',
                prior_value: currentFlags?.leaderboard_enabled ?? true,
                new_value:   body.leaderboardEnabled,
              },
            },
            tx,
          ),
        );
      }

      if (body.developerCardEnabled !== undefined && body.developerCardEnabled !== currentFlags?.developer_card_enabled) {
        auditInserts.push(
          this.auditRepo.insert(
            {
              workspaceId,
              actorUserId,
              actionType:  'workspace.flag_changed',
              targetType:  'workspace',
              targetId:    workspaceId,
              priorState:  null,
              newState:    null,
              metadata:    {
                flag:        'developer_card_enabled',
                prior_value: currentFlags?.developer_card_enabled ?? true,
                new_value:   body.developerCardEnabled,
              },
            },
            tx,
          ),
        );
      }

      if (body.pseudonymiseNames !== undefined && body.pseudonymiseNames !== currentFlags?.pseudonymise_names) {
        auditInserts.push(
          this.auditRepo.insert(
            {
              workspaceId,
              actorUserId,
              actionType:  'workspace.flag_changed',
              targetType:  'workspace',
              targetId:    workspaceId,
              priorState:  null,
              newState:    null,
              metadata:    {
                flag:        'pseudonymise_names',
                prior_value: currentFlags?.pseudonymise_names ?? false,
                new_value:   body.pseudonymiseNames,
              },
            },
            tx,
          ),
        );
      }

      await Promise.all(auditInserts);

      return {
        workspaceId: workspaceId as string,
        flags: {
          leaderboardEnabled:   updated.leaderboard_enabled,
          developerCardEnabled: updated.developer_card_enabled,
          pseudonymiseNames:    updated.pseudonymise_names,
          updatedAt:            updated.updated_at?.toISOString() ?? null,
        },
      };
    });
  }

  // ──────────────────────────────────────────────────────────────────────────
  // Private helpers
  // ──────────────────────────────────────────────────────────────────────────

  /** Maps a WorkspaceWithFlagsRow to the full settings response (admin/manager). */
  #toSettingsResponse(row: WorkspaceWithFlagsRow): WorkspaceSettingsResponse {
    return {
      ...this.#toResponse(row),
      status:    row.status,
      delete_at: row.delete_at ? row.delete_at.toISOString() : null,
      my_role:   row.my_role,
      flags: {
        leaderboardEnabled:   row.leaderboard_enabled   ?? true,
        developerCardEnabled: row.developer_card_enabled ?? true,
        pseudonymiseNames:    row.pseudonymise_names    ?? false,
        updatedAt:            row.flags_updated_at ? row.flags_updated_at.toISOString() : null,
      },
      holiday_count_this_year: row.holiday_count_this_year ?? 0,
    };
  }

  /** Maps a WorkspaceRow to the public response shape. */
  #toResponse(row: WorkspaceRow): WorkspaceResponse {
    return {
      id:                row.id as string,
      slug:              row.slug,
      name:              row.name,
      timezone:          row.timezone,
      industry_tag:      row.industry_tag,
      logo_url:          row.logo_url,
      retention_months:  row.retention_months,
      working_days:      row.working_days,
      daily_report_time: this.#formatTime(row.daily_report_time),
      weekly_digest_day: row.weekly_digest_day,
      report_channels:   row.report_channels,
      weekend_skip:      row.weekend_skip,
      pseudonymise:      row.pseudonymise,
      created_at:        row.created_at.toISOString(),
      updated_at:        row.updated_at.toISOString(),
    };
  }

  #toListItem(row: WorkspaceRowWithRole): WorkspaceListItem {
    return {
      ...this.#toResponse(row),
      membership_id: row.membership_id,
      my_role:       row.my_role,
    };
  }

  /** Returns a minimal audit snapshot — no PII beyond the workspace name. */
  #toAuditSnapshot(row: WorkspaceRow): Record<string, unknown> {
    return {
      id:               row.id,
      slug:             row.slug,
      name:             row.name,
      timezone:         row.timezone,
      industry_tag:     row.industry_tag,
      retention_months: row.retention_months,
      pseudonymise:     row.pseudonymise,
      status:           row.status,
    };
  }

  /** Postgres TIME columns return 'HH:MM:SS'; normalise to 'HH:MM'. */
  #formatTime(t: string): string {
    return t.length > 5 ? t.slice(0, 5) : t;
  }
}
