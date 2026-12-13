/**
 * TotpService — Module 14.3 Two-Factor Authentication business logic.
 *
 * Covers all 2FA flows:
 *   setupTwoFa          — generates pending TOTP secret, returns QR code URL
 *   verifyAndEnable     — confirms code, promotes secret, issues recovery codes
 *   loginWithCode       — completes login after password step (challengeToken + code)
 *   loginWithRecovery   — completes login with a recovery code; rotates all codes
 *   regenerateRecovery  — rotates recovery codes on user request (password re-auth)
 *   disableTwoFa        — disables 2FA; blocked when workspace enforces it
 *   setEnforcement      — admin sets workspace-level 2FA role enforcement
 *
 * Rules enforced:
 *   §11.4.1  TOTP secret encrypted with KMS-derived key at rest.
 *   §11.4.2  Recovery codes hashed (Argon2id), shown once, single-use.
 *            Use rotates ALL codes.
 *   §4.7.1   Audit written in same transaction as action.
 *   §5.4.3   No external I/O inside transactions.
 *
 * KMS key injection:
 *   The KMS key (32-byte Buffer) is injected at construction time.
 *   In production this is fetched from the SecretsVault at worker start.
 *   Key ref: `global/totp-kms-key`
 */

import { AppError }                  from '../../shared/errors/codes.js';
import {
  generateTotpSecret,
  buildTotpUri,
  verifyTotpCode,
  encryptTotpSecret,
  decryptTotpSecret,
  generateRecoveryCodes,
  hashRecoveryCode,
  verifyRecoveryCode,
  RECOVERY_CODE_COUNT,
}                                    from '../../shared/utils/totp.js';
import { verifyPassword }            from '../../shared/utils/password.js';
import { TotpLockoutStore }          from '../../shared/http/auth-rate-limit.js';
import type { DatabaseTransaction }  from '../../shared/db/types.js';
import type { UserId, WorkspaceId }  from '../../shared/types/branded.js';
import type { TotpRepository }       from './totp.repository.js';
import type { TotpChallengeStore }   from './totp-challenge.store.js';
import type { SessionsRepository }   from './sessions.repository.js';
import type { UsersRepository }      from './users.repository.js';
import type { AuditRepository }      from '../audit/audit.repository.js';
import type {
  TotpSetupResponse,
  TotpVerifyResponse,
  LoginChallengeResponse,
  RegenerateRecoveryCodesResponse,
  TwoFaEnforcementResponse,
}                                    from './totp.schemas.js';
import type { AuthSuccessResponse }  from './auth.schemas.js';

/** Pending TOTP enrollment window: 10 minutes. */
const PENDING_TTL_MS = 10 * 60 * 1_000;

/** Grace period for workspace-enforced 2FA: 7 days. */
const GRACE_PERIOD_MS = 7 * 24 * 60 * 60 * 1_000;

/** App name displayed in authenticator apps. */
const TOTP_ISSUER = 'DevPulse';

/** How many remaining codes trigger the low-codes notification. */
const LOW_CODES_THRESHOLD = 2;

export interface TotpNotificationEnqueuer {
  enqueueTwoFaCodeLow(userId: UserId, remainingCount: number): Promise<void>;
  enqueueTwoFaCodesRotated(userId: UserId): Promise<void>;
  enqueueTwoFaEnforcementStarted(userId: UserId, graceEndsAt: Date): Promise<void>;
}

export class TotpService {
  readonly #lockout = new TotpLockoutStore();

  constructor(
    private readonly totpRepo:        TotpRepository,
    private readonly sessionsRepo:     SessionsRepository,
    private readonly usersRepo:        UsersRepository,
    private readonly auditRepo:        AuditRepository,
    private readonly challengeStore:   TotpChallengeStore,
    private readonly notifier:         TotpNotificationEnqueuer,
    private readonly withTransaction:  DatabaseTransaction,
    private readonly kmsKey:           Buffer,
  ) {}

  // ──────────────────────────────────────────────────────────────────────────
  // Setup
  // ──────────────────────────────────────────────────────────────────────────

  /**
   * Initiates 2FA enrollment: generates a TOTP secret, encrypts it, writes
   * the pending columns, and returns the QR code URI.
   *
   * The secret is NOT active until /me/2fa/verify confirms it.
   *
   * @example
   * const setup = await totpService.setupTwoFa(userId);
   * // Return setup.secret and setup.qrCodeUrl to the frontend for QR display.
   */
  async setupTwoFa(userId: UserId): Promise<TotpSetupResponse> {
    const state = await this.totpRepo.getTotpState(userId);
    if (!state) throw new AppError('NOT_FOUND');

    if (state.totp_secret_enc) throw new AppError('TOTP_ALREADY_ENABLED');

    // Allow re-setup if previous pending has expired; reject if still active
    if (
      state.totp_pending_enc &&
      state.totp_pending_expires_at &&
      state.totp_pending_expires_at > new Date()
    ) {
      throw new AppError('TOTP_SETUP_PENDING');
    }

    const plainSecret = generateTotpSecret();
    const encBlob     = encryptTotpSecret(plainSecret, this.kmsKey);
    const expiresAt   = new Date(Date.now() + PENDING_TTL_MS);

    const user = await this.usersRepo.findById(userId);
    if (!user) throw new AppError('NOT_FOUND');

    await this.withTransaction(async (tx) => {
      await this.totpRepo.setPendingSecret(userId, encBlob, expiresAt, tx);

      await this.auditRepo.insert(
        {
          workspaceId:  null,
          actorUserId:  userId,
          actionType:   'auth.2fa_setup_initiated',
          targetType:   'user',
          targetId:     userId as string,
          priorState:   null,
          newState:     { pending_expires_at: expiresAt.toISOString() },
          metadata:     {},
        },
        tx,
      );
    });

    return {
      secret:    plainSecret,
      qrCodeUrl: buildTotpUri(user.email, TOTP_ISSUER, plainSecret),
      expiresAt: expiresAt.toISOString(),
    };
  }

  // ──────────────────────────────────────────────────────────────────────────
  // Verify (confirm enrollment)
  // ──────────────────────────────────────────────────────────────────────────

  /**
   * Confirms the TOTP code against the pending secret.
   * On success:
   *   1. Promotes pending → active secret.
   *   2. Generates 10 recovery codes, hashes each, inserts into DB.
   *   3. Returns plain-text codes (SHOWN ONCE).
   *   4. Writes audit log.
   */
  async verifyAndEnable(
    userId: UserId,
    code:   string,
  ): Promise<TotpVerifyResponse> {
    const state = await this.totpRepo.getTotpState(userId);
    if (!state) throw new AppError('NOT_FOUND');
    if (state.totp_secret_enc) throw new AppError('TOTP_ALREADY_ENABLED');
    if (!state.totp_pending_enc) throw new AppError('TOTP_SETUP_EXPIRED');

    if (
      !state.totp_pending_expires_at ||
      state.totp_pending_expires_at < new Date()
    ) {
      throw new AppError('TOTP_SETUP_EXPIRED');
    }

    const plainSecret = decryptTotpSecret(state.totp_pending_enc, this.kmsKey);
    if (!verifyTotpCode(code, plainSecret)) {
      throw new AppError('INVALID_2FA_CODE');
    }

    // Generate recovery codes outside the transaction (Argon2id is CPU-bound)
    const plainCodes  = generateRecoveryCodes();
    const hashedCodes = await Promise.all(plainCodes.map(hashRecoveryCode));

    await this.withTransaction(async (tx) => {
      await this.totpRepo.activatePendingSecret(userId, tx);
      await this.totpRepo.deleteAllRecoveryCodes(userId, tx);
      await this.totpRepo.insertRecoveryCodes(userId, hashedCodes, 1, tx);

      await this.auditRepo.insert(
        {
          workspaceId:  null,
          actorUserId:  userId,
          actionType:   'auth.2fa_enabled',
          targetType:   'user',
          targetId:     userId as string,
          priorState:   { totp_enabled: false },
          newState:     { totp_enabled: true },
          metadata:     { recovery_code_count: RECOVERY_CODE_COUNT },
        },
        tx,
      );
    });

    return { recoveryCodes: plainCodes };
  }

  // ──────────────────────────────────────────────────────────────────────────
  // Login — 2FA step
  // ──────────────────────────────────────────────────────────────────────────

  /**
   * Completes login after the 2FA challenge step.
   * Called with the challengeToken issued by POST /auth/login.
   *
   * @example
   * const auth = await totpService.loginWithCode('base64url...', '123456', ip, ua);
   * // auth.session_token → place in Set-Cookie
   */
  async loginWithCode(
    challengeToken: string,
    code:           string,
    meta:           { ip?: string; userAgent?: string; rememberMe?: boolean },
  ): Promise<AuthSuccessResponse> {
    const challenge = this.challengeStore.consume(challengeToken);
    if (!challenge) throw new AppError('TOTP_CHALLENGE_INVALID');

    const { userId, rememberMe, ip, userAgent } = challenge;
    const lockKey = `totp:${userId}`;

    if (this.#lockout.isLocked(lockKey)) {
      const secs = this.#lockout.lockoutRemainingSeconds(lockKey);
      throw new AppError('TOTP_LOCKED', { retryAfterSeconds: secs });
    }

    const state = await this.totpRepo.getTotpState(userId);
    if (!state?.totp_secret_enc) throw new AppError('TOTP_NOT_ENABLED');

    const plainSecret = decryptTotpSecret(state.totp_secret_enc, this.kmsKey);
    if (!verifyTotpCode(code, plainSecret)) {
      this.#lockout.recordFailure(lockKey);
      throw new AppError('INVALID_2FA_CODE');
    }

    this.#lockout.reset(lockKey);

    // Re-issue challenge on success if we need rememberMe from original login
    const effectiveRememberMe = meta.rememberMe ?? rememberMe;

    return this.withTransaction(async (tx) => {
      const sessionToken = await this.sessionsRepo.createSession(userId, tx, {
        rememberMe:  effectiveRememberMe,
        ip:          meta.ip ?? ip,
        userAgent:   meta.userAgent ?? userAgent,
      });

      await this.auditRepo.insert(
        {
          workspaceId:  null,
          actorUserId:  userId,
          actionType:   'auth.login_2fa_success',
          targetType:   'user',
          targetId:     userId as string,
          priorState:   null,
          newState:     null,
          metadata:     { ip: meta.ip ?? ip ?? null, user_agent: meta.userAgent ?? userAgent ?? null },
        },
        tx,
      );

      const user = await this.usersRepo.findById(userId, tx);
      if (!user) throw new AppError('NOT_FOUND');
      const memberships = await this.usersRepo.findMemberships(userId, tx);

      return {
        session_token: sessionToken,
        user: {
          id:                 user.id as string,
          email:              user.email,
          full_name:          user.full_name,
          role_label:         user.role_label,
          notification_prefs: user.notification_prefs,
          has_password:       user.has_password,
          sso_provider:       user.sso_provider,
          totp_enabled:       true,
          created_at:         user.created_at.toISOString(),
          updated_at:         user.updated_at.toISOString(),
          memberships: memberships.map(m => ({
            membership_id:      m.membership_id,
            workspace_id:       m.workspace_id,
            workspace_name:     m.workspace_name,
            workspace_slug:     m.workspace_slug,
            workspace_logo_url: m.workspace_logo_url,
            workspace_timezone: m.workspace_timezone,
            role:               m.role,
          })),
        },
      };
    });
  }

  // ──────────────────────────────────────────────────────────────────────────
  // Login — recovery code step
  // ──────────────────────────────────────────────────────────────────────────

  /**
   * Completes login using a backup recovery code.
   * On success ALL existing codes are rotated (PRD §14.3).
   * Fresh codes are returned in the response for the user to save.
   */
  async loginWithRecovery(
    challengeToken: string,
    plainCode:      string,
    meta:           { ip?: string; userAgent?: string },
  ): Promise<{ auth: AuthSuccessResponse; newRecoveryCodes: string[] }> {
    const challenge = this.challengeStore.consume(challengeToken);
    if (!challenge) throw new AppError('TOTP_CHALLENGE_INVALID');

    const { userId, rememberMe, ip, userAgent } = challenge;

    const unusedCodes = await this.totpRepo.getUnusedRecoveryCodes(userId);
    if (unusedCodes.length === 0) throw new AppError('RECOVERY_CODE_INVALID');

    // Linear scan — Argon2id verify each hash (sequential to limit memory pressure)
    let matchedId: string | null = null;
    for (const row of unusedCodes) {
      if (await verifyRecoveryCode(plainCode, row.code_hash)) {
        matchedId = row.id;
        break;
      }
    }
    if (!matchedId) throw new AppError('RECOVERY_CODE_INVALID');

    // Generate fresh rotation outside TX (Argon2id is CPU-bound, §5.4.3)
    const freshPlain  = generateRecoveryCodes();
    const freshHashed = await Promise.all(freshPlain.map(hashRecoveryCode));
    const nextRotation = (unusedCodes[0]?.rotation_count ?? 0) + 1;

    const sessionToken = await this.withTransaction(async (tx) => {
      // Mark the matched code used
      await this.totpRepo.markRecoveryCodeUsed(matchedId!, tx);

      // Rotate all codes
      await this.totpRepo.deleteAllRecoveryCodes(userId, tx);
      await this.totpRepo.insertRecoveryCodes(userId, freshHashed, nextRotation, tx);

      const token = await this.sessionsRepo.createSession(userId, tx, {
        rememberMe: rememberMe,
        ip:         meta.ip ?? ip,
        userAgent:  meta.userAgent ?? userAgent,
      });

      await this.auditRepo.insert(
        {
          workspaceId:  null,
          actorUserId:  userId,
          actionType:   'auth.login_recovery_code_used',
          targetType:   'user',
          targetId:     userId as string,
          priorState:   null,
          newState:     null,
          metadata:     {
            rotation_count: nextRotation,
            ip:             meta.ip ?? ip ?? null,
            user_agent:     meta.userAgent ?? userAgent ?? null,
          },
        },
        tx,
      );

      return token;
    });

    // Post-TX: enqueue Module 10 notification for code rotation (§5.4.3)
    await this.notifier.enqueueTwoFaCodesRotated(userId);

    const user        = await this.usersRepo.findById(userId);
    if (!user) throw new AppError('NOT_FOUND');
    const memberships = await this.usersRepo.findMemberships(userId);

    return {
      auth: {
        session_token: sessionToken,
        user: {
          id:                 user.id as string,
          email:              user.email,
          full_name:          user.full_name,
          role_label:         user.role_label,
          notification_prefs: user.notification_prefs,
          has_password:       user.has_password,
          sso_provider:       user.sso_provider,
          totp_enabled:       true,
          created_at:         user.created_at.toISOString(),
          updated_at:         user.updated_at.toISOString(),
          memberships: memberships.map(m => ({
            membership_id:      m.membership_id,
            workspace_id:       m.workspace_id,
            workspace_name:     m.workspace_name,
            workspace_slug:     m.workspace_slug,
            workspace_logo_url: m.workspace_logo_url,
            workspace_timezone: m.workspace_timezone,
            role:               m.role,
          })),
        },
      },
      newRecoveryCodes: freshPlain,
    };
  }

  // ──────────────────────────────────────────────────────────────────────────
  // Regenerate recovery codes
  // ──────────────────────────────────────────────────────────────────────────

  /**
   * Generates a fresh set of 10 recovery codes on user request.
   * Requires password re-authentication.
   * Returns the fresh codes (shown ONCE).
   */
  async regenerateRecovery(
    userId:   UserId,
    password: string,
  ): Promise<RegenerateRecoveryCodesResponse> {
    const state = await this.totpRepo.getTotpState(userId);
    if (!state?.totp_secret_enc) throw new AppError('TOTP_NOT_ENABLED');

    // Re-auth: verify current password
    const userAuth = await this.usersRepo.findByEmail(
      (await this.usersRepo.findById(userId))?.email ?? '',
    );
    if (!userAuth?.password_hash) throw new AppError('NOT_FOUND');
    if (!await verifyPassword(userAuth.password_hash, password)) {
      throw new AppError('INVALID_CREDENTIALS');
    }

    // Hash outside TX
    const freshPlain  = generateRecoveryCodes();
    const freshHashed = await Promise.all(freshPlain.map(hashRecoveryCode));

    const currentCount = await this.totpRepo.countUnusedRecoveryCodes(userId);
    const nextRotation = currentCount > 0
      ? ((await this.totpRepo.getUnusedRecoveryCodes(userId))[0]?.rotation_count ?? 0) + 1
      : 1;

    await this.withTransaction(async (tx) => {
      await this.totpRepo.deleteAllRecoveryCodes(userId, tx);
      await this.totpRepo.insertRecoveryCodes(userId, freshHashed, nextRotation, tx);

      await this.auditRepo.insert(
        {
          workspaceId:  null,
          actorUserId:  userId,
          actionType:   'auth.recovery_codes_regenerated',
          targetType:   'user',
          targetId:     userId as string,
          priorState:   null,
          newState:     { rotation_count: nextRotation },
          metadata:     {},
        },
        tx,
      );
    });

    return { recoveryCodes: freshPlain };
  }

  // ──────────────────────────────────────────────────────────────────────────
  // Disable 2FA
  // ──────────────────────────────────────────────────────────────────────────

  /**
   * Disables 2FA for the user.
   * Blocked when any workspace the user belongs to enforces 2FA for their role.
   * Requires password re-authentication.
   */
  async disableTwoFa(userId: UserId, password: string): Promise<void> {
    const state = await this.totpRepo.getTotpState(userId);
    if (!state?.totp_secret_enc) throw new AppError('TOTP_NOT_ENABLED');

    // Workspace enforcement check
    const enforcingWorkspaces = await this.totpRepo.getWorkspacesEnforcing2faForUser(userId);
    if (enforcingWorkspaces.length > 0) {
      throw new AppError('TWO_FA_REQUIRED_BY_WORKSPACE');
    }

    // Re-auth
    const userAuth = await this.usersRepo.findByEmail(
      (await this.usersRepo.findById(userId))?.email ?? '',
    );
    if (!userAuth?.password_hash) throw new AppError('NOT_FOUND');
    if (!await verifyPassword(userAuth.password_hash, password)) {
      throw new AppError('INVALID_CREDENTIALS');
    }

    await this.withTransaction(async (tx) => {
      await this.totpRepo.clearTotpSecret(userId, tx);
      await this.totpRepo.deleteAllRecoveryCodes(userId, tx);

      await this.auditRepo.insert(
        {
          workspaceId:  null,
          actorUserId:  userId,
          actionType:   'auth.2fa_disabled',
          targetType:   'user',
          targetId:     userId as string,
          priorState:   { totp_enabled: true },
          newState:     { totp_enabled: false },
          metadata:     {},
        },
        tx,
      );
    });
  }

  // ──────────────────────────────────────────────────────────────────────────
  // Workspace enforcement (admin)
  // ──────────────────────────────────────────────────────────────────────────

  /**
   * Sets workspace-level 2FA enforcement for a role set.
   * Only 'admin' and 'manager' are valid; 'developer' is always excluded.
   *
   * After updating, sets a 7-day grace deadline for affected members who have
   * not yet enabled 2FA, and enqueues Module 10 notifications.
   */
  async setEnforcement(
    workspaceId:  WorkspaceId,
    actorUserId:  UserId,
    newRoles:     string[],
  ): Promise<TwoFaEnforcementResponse> {
    // Guard: developer must never be in the enforced set
    if (newRoles.includes('developer')) {
      throw new AppError('FORBIDDEN_ROLE', { detail: 'Developer role cannot have 2FA enforced.' });
    }

    // Find members who will need grace deadlines (before updating flags)
    const affectedMembers = await this.totpRepo.getMembersWithoutTotpForRoles(
      workspaceId,
      newRoles,
    );

    const graceEndsAt = new Date(Date.now() + GRACE_PERIOD_MS);

    await this.withTransaction(async (tx) => {
      await this.totpRepo.setEnforcedRoles(workspaceId, newRoles, tx);

      // Set grace deadline for each affected member
      for (const member of affectedMembers) {
        await this.totpRepo.setGraceDeadline(member.user_id, graceEndsAt, tx);
      }

      await this.auditRepo.insert(
        {
          workspaceId,
          actorUserId,
          actionType:   'auth.2fa_enforcement_changed',
          targetType:   'workspace',
          targetId:     workspaceId,
          priorState:   null,
          newState:     { enforce_2fa_for_roles: newRoles },
          metadata:     {
            affected_member_count: affectedMembers.length,
            grace_ends_at:         graceEndsAt.toISOString(),
          },
        },
        tx,
      );
    });

    // Post-TX: enqueue Module 10 notifications (§5.4.3 — no I/O inside TX)
    for (const member of affectedMembers) {
      await this.notifier.enqueueTwoFaEnforcementStarted(member.user_id, graceEndsAt);
    }

    return {
      enforceForRoles:      newRoles,
      membersNotifiedCount: affectedMembers.length,
    };
  }

  // ──────────────────────────────────────────────────────────────────────────
  // Helpers used by auth.service.ts login flow
  // ──────────────────────────────────────────────────────────────────────────

  /**
   * Issues a challenge token after successful password verification.
   * The caller (auth.service.login) invokes this when totp_secret_enc IS NOT NULL.
   */
  issueChallengeToken(
    userId:    UserId,
    opts:      { rememberMe?: boolean; ip?: string; userAgent?: string },
  ): LoginChallengeResponse {
    const challengeToken = this.challengeStore.issue(userId, opts);
    const expiresAt      = new Date(Date.now() + 5 * 60 * 1_000);

    return {
      requires2fa:    true,
      challengeToken,
      expiresAt:      expiresAt.toISOString(),
    };
  }
}
