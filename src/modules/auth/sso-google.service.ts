/**
 * SsoGoogleService — Google OAuth2 + PKCE authentication flow.
 *
 * PRD §14.1 "Google SSO":
 *   - GET /auth/sso/google          → generate PKCE state, redirect to Google
 *   - GET /auth/sso/google/callback → exchange code, provision/login user
 *
 * Security invariants:
 *   - OAuth2 + PKCE (RFC 7636): code_verifier kept server-side, never sent to Google;
 *     code_challenge = BASE64URL(SHA256(code_verifier)) is sent to Google.
 *   - CSRF protection: `state` is random opaque token stored in google_sso_states.
 *   - SSO users with no password cannot set one without explicit /auth/password flow.
 *   - If a Google email matches an existing password-account user, SSO_EMAIL_CONFLICT
 *     is thrown — user must link accounts from settings, never auto-merged.
 *   - No SSO state row reuse — each flow gets a new row, consumed on callback.
 *
 * Rules §4.7.1  — audit written in same transaction as user creation / session.
 * Rules §5.4.3  — no external I/O inside transactions.
 */

import crypto                       from 'node:crypto';
import { AppError }                  from '../../shared/errors/codes.js';
import { AuditActionType }           from '../audit/types.js';
import type { DatabaseClient }       from '../../shared/db/types.js';
import type { DatabaseTransaction }  from '../../shared/db/types.js';
import type { UsersRepository }      from './users.repository.js';
import type { SessionsRepository }   from './sessions.repository.js';
import type { AuditRepository }      from '../audit/audit.repository.js';
import type { UserId }               from '../../shared/types/branded.js';
import type { AuthSuccessResponse }  from './auth.schemas.js';

/** TTL for google_sso_states rows (10 minutes per PRD §14.1). */
const SSO_STATE_TTL_MS = 10 * 60 * 1000;

export interface GoogleSsoStateRow {
  id:            string;
  state:         string;
  code_verifier: string;
  redirect_uri:  string;
  user_id:       string | null;
  consumed_at:   Date | null;
  expires_at:    Date;
  created_at:    Date;
}

/** Google's token endpoint response shape (subset we need). */
interface GoogleTokenResponse {
  access_token: string;
  id_token:     string;
  token_type:   string;
}

/** Google's userinfo endpoint response shape. */
interface GoogleUserInfo {
  sub:            string;
  email:          string;
  email_verified: boolean;
  name:           string;
  picture?:       string;
}

/** Interface for the Google OAuth HTTP client — injectable for testing. */
export interface GoogleOAuthClient {
  exchangeCode(opts: {
    code:          string;
    codeVerifier:  string;
    redirectUri:   string;
  }): Promise<GoogleTokenResponse>;

  getUserInfo(accessToken: string): Promise<GoogleUserInfo>;
}

export interface SsoGoogleStateRepository {
  insert(opts: {
    state:        string;
    codeVerifier: string;
    redirectUri:  string;
    userId:       string | null;
    expiresAt:    Date;
  }, tx: DatabaseClient): Promise<void>;

  findByState(state: string, client: DatabaseClient): Promise<GoogleSsoStateRow | null>;
  markConsumed(id: string, tx: DatabaseClient): Promise<boolean>;
}

export class SsoGoogleService {
  constructor(
    private readonly usersRepo:        UsersRepository,
    private readonly sessionsRepo:     SessionsRepository,
    private readonly ssoStateRepo:     SsoGoogleStateRepository,
    private readonly auditRepo:        AuditRepository,
    private readonly googleClient:     GoogleOAuthClient,
    private readonly withTransaction:  DatabaseTransaction,
  ) {}

  /**
   * Initiates the Google SSO flow.
   * Returns the redirect URL to send the browser to Google.
   *
   * Steps:
   *   1. Generate random PKCE code_verifier (32 bytes, base64url).
   *   2. Derive code_challenge = BASE64URL(SHA256(code_verifier)).
   *   3. Generate random CSRF state token.
   *   4. Store (state, code_verifier, redirect_uri) in google_sso_states.
   *   5. Return Google authorization URL for browser redirect.
   */
  async startFlow(
    redirectUri: string,
    googleClientId: string,
  ): Promise<{ redirectUrl: string }> {
    const codeVerifier = crypto.randomBytes(32).toString('base64url');
    const codeChallenge = crypto
      .createHash('sha256')
      .update(codeVerifier)
      .digest('base64url');

    const state     = crypto.randomBytes(24).toString('base64url');
    const expiresAt = new Date(Date.now() + SSO_STATE_TTL_MS);

    await this.withTransaction(async (tx) => {
      await this.ssoStateRepo.insert(
        { state, codeVerifier, redirectUri, userId: null, expiresAt },
        tx,
      );
    });

    const params = new URLSearchParams({
      client_id:             googleClientId,
      response_type:         'code',
      scope:                 'openid email profile',
      redirect_uri:          redirectUri,
      state,
      code_challenge:        codeChallenge,
      code_challenge_method: 'S256',
      access_type:           'online',
    });

    return {
      redirectUrl: `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`,
    };
  }

  /**
   * Handles the Google OAuth callback.
   *
   * Steps:
   *   1. Validate state (CSRF) — look up in google_sso_states, check not consumed/expired.
   *   2. Exchange code for tokens using code_verifier (PKCE).
   *   3. Fetch user info from Google.
   *   4. Look up existing user by Google email.
   *   5. If email matches a password-account user → SSO_EMAIL_CONFLICT.
   *   6. If new user → provision account (INSERT users).
   *   7. Create session + write audit.
   */
  async handleCallback(
    code:        string,
    state:       string,
    redirectUri: string,
    meta: { ip?: string; userAgent?: string } = {},
  ): Promise<AuthSuccessResponse> {
    // Step 1: Validate CSRF state
    const ssoState = await this.ssoStateRepo.findByState(state, this.withTransaction as unknown as DatabaseClient);
    if (!ssoState) {
      throw new AppError('SSO_STATE_INVALID');
    }

    if (ssoState.expires_at < new Date() || ssoState.consumed_at !== null) {
      throw new AppError('SSO_STATE_INVALID');
    }

    // Step 2: Exchange code for tokens (outside transaction — external HTTP)
    const tokens = await this.googleClient.exchangeCode({
      code,
      codeVerifier: ssoState.code_verifier,
      redirectUri:  ssoState.redirect_uri,
    });

    // Step 3: Fetch user info from Google (outside transaction — external HTTP)
    const googleUser = await this.googleClient.getUserInfo(tokens.access_token);

    if (!googleUser.email_verified) {
      throw new AppError('SSO_STATE_INVALID');
    }

    // Step 4: Look up existing user by email
    const existingUser = await this.usersRepo.findByEmail(googleUser.email);

    // Step 5: Conflict — email belongs to a password-account user
    if (existingUser && existingUser.sso_provider === null) {
      throw new AppError('SSO_EMAIL_CONFLICT');
    }

    return this.withTransaction(async (tx) => {
      // Consume state atomically — prevents replay
      const consumed = await this.ssoStateRepo.markConsumed(ssoState.id, tx);
      if (!consumed) {
        throw new AppError('SSO_STATE_INVALID');
      }

      let userId: UserId;
      let isNewUser = false;

      if (existingUser) {
        // Existing SSO user — just log in
        userId = existingUser.id;
      } else {
        // Step 6: Provision new user
        const newUser = await this.usersRepo.insert(
          {
            email:             googleUser.email,
            fullName:          googleUser.name,
            passwordHash:      null,
            ssoProvider:       'google',
            roleLabel:         null,
            notificationPrefs: undefined,
          },
          tx,
        );
        userId    = newUser.id;
        isNewUser = true;

        await this.auditRepo.insert(
          {
            workspaceId: null,
            actorUserId: userId,
            actionType:  AuditActionType.AUTH_SSO_ACCOUNT_PROVISIONED,
            targetType:  'user',
            targetId:    userId as string,
            priorState:  null,
            newState:    { email: googleUser.email, sso_provider: 'google' },
            metadata:    { google_sub: googleUser.sub },
          },
          tx,
        );
      }

      const sessionToken = await this.sessionsRepo.createSession(userId, tx, {
        ip:        meta.ip,
        userAgent: meta.userAgent,
      });

      await this.auditRepo.insert(
        {
          workspaceId: null,
          actorUserId: userId,
          actionType:  AuditActionType.AUTH_LOGIN_SSO_GOOGLE,
          targetType:  'user',
          targetId:    userId as string,
          priorState:  null,
          newState:    null,
          metadata:    {
            ip:         meta.ip ?? null,
            user_agent: meta.userAgent ?? null,
            is_new_user: isNewUser,
          },
        },
        tx,
      );

      const user       = (await this.usersRepo.findById(userId))!;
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
          totp_enabled:       user.totp_enabled,
          created_at:         user.created_at.toISOString(),
          updated_at:         user.updated_at.toISOString(),
          memberships:        memberships.map(m => ({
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
}
