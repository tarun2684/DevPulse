/**
 * Shared error code catalogue (Rules §8.4.3).
 * Every AppError subclass uses a code from this file.
 * Add new codes here — never inline them in feature code.
 *
 * HTTP status mapping is defined alongside each code so controllers can
 * delegate status selection to the error itself.
 */

export const ERROR_CODES = {
  // ── Auth (PRD §1.2, §14) ──────────────────────────────────────────────────
  UNAUTHENTICATED:          { http: 401, message: 'Authentication required.' },
  SESSION_EXPIRED:          { http: 401, message: 'Session has expired.' },
  /** Never reveals whether the email exists (Rules §11.3.3). */
  INVALID_CREDENTIALS:      { http: 401, message: 'Invalid credentials.' },
  /** Email is already registered; caller can offer login instead. */
  EMAIL_ALREADY_REGISTERED: { http: 409, message: 'An account with this email already exists.' },
  /** New password violates the password policy (min 8, uppercase, digit, special). */
  PASSWORD_POLICY_VIOLATION: {
    http: 400,
    message: 'Password does not meet the security requirements.',
  },
  /** New password matches one of the last 5 stored hashes (Rules §11.3.2). */
  PASSWORD_REUSE_DENIED:    { http: 409, message: 'This password was used recently. Please choose a different one.' },
  /**
   * Alias for PASSWORD_REUSE_DENIED used in password-management contexts.
   * Exposed as a distinct code so the frontend can show a specific "recently used"
   * message on the change-password form without matching on the generic reuse code.
   * Both codes share the same HTTP status and message.
   */
  PASSWORD_RECENTLY_USED:   { http: 409, message: 'This password was used recently. Please choose a different one.' },
  /** Current password is required to change password but was not provided or is wrong. */
  CURRENT_PASSWORD_REQUIRED: { http: 403, message: 'Current password is required to change your password.' },
  /** Session ID not found or already revoked. */
  SESSION_NOT_FOUND:        { http: 404, message: 'Session not found.' },

  // ── Two-Factor Authentication (PRD §14.3) ────────────────────────────────
  /** TOTP code or recovery code did not match (wrong code or wrong window). */
  INVALID_2FA_CODE:         { http: 400, message: 'Invalid verification code. Please try again.' },
  /** TOTP verification is temporarily locked (3 consecutive failures → 15 min). */
  TOTP_LOCKED:              { http: 429, message: '2FA verification is temporarily locked. Please try again in 15 minutes.' },
  /** 2FA is not enabled on the account; the requested operation requires it. */
  TOTP_NOT_ENABLED:         { http: 409, message: '2FA is not enabled on this account.' },
  /** 2FA is already enabled; the requested setup operation is a no-op. */
  TOTP_ALREADY_ENABLED:     { http: 409, message: '2FA is already enabled on this account.' },
  /** A pending 2FA enrollment exists; call /me/2fa/verify to complete or wait for expiry. */
  TOTP_SETUP_PENDING:       { http: 409, message: 'A 2FA enrollment is already in progress. Verify the pending code or wait for it to expire.' },
  /** The pending 2FA enrollment secret has expired (10-minute window exceeded). */
  TOTP_SETUP_EXPIRED:       { http: 410, message: '2FA enrollment has expired. Please start setup again.' },
  /**
   * User tried to disable 2FA but the workspace enforces it for their role.
   * They must leave the workspace or wait for the admin to change enforcement.
   */
  TWO_FA_REQUIRED_BY_WORKSPACE: {
    http: 403,
    message: 'Two-factor authentication is required by your workspace and cannot be disabled.',
  },
  /**
   * The 2FA challenge token (issued after password login when 2FA is required)
   * was not found, has expired, or was already consumed.
   */
  TOTP_CHALLENGE_INVALID:   { http: 400, message: 'The 2FA challenge session is invalid or has expired. Please log in again.' },
  /** Recovery code did not match any unused code for the user. */
  RECOVERY_CODE_INVALID:    { http: 400, message: 'Recovery code is invalid or has already been used.' },

  // ── Magic link (PRD §14.1) ────────────────────────────────────────────────
  /** Magic link token not found, tampered, or already expired at lookup time. */
  MAGIC_LINK_INVALID:  { http: 400, message: 'Magic link is invalid. Please request a new one.' },
  /** Magic link token found but expires_at < now(). */
  MAGIC_LINK_EXPIRED:  { http: 410, message: 'Magic link has expired. Please request a new one.' },
  /** Magic link token already consumed (used_at IS NOT NULL). */
  MAGIC_LINK_USED:     { http: 410, message: 'Magic link has already been used. Please request a new one.' },

  // ── Password reset (PRD §14.1) ────────────────────────────────────────────
  /** Password reset token not found, tampered, or malformed. */
  PASSWORD_RESET_INVALID:  { http: 400, message: 'Password reset link is invalid. Please request a new one.' },
  /** Password reset token found but expires_at < now(). */
  PASSWORD_RESET_EXPIRED:  { http: 410, message: 'Password reset link has expired. Please request a new one.' },
  /** Password reset token already consumed (used_at IS NOT NULL). */
  PASSWORD_RESET_USED:     { http: 410, message: 'Password reset link has already been used. Please request a new one.' },

  // ── Google SSO (PRD §14.1) ────────────────────────────────────────────────
  /** OAuth CSRF state for Google SSO not found, expired, or already consumed. */
  SSO_STATE_INVALID:        { http: 400, message: 'SSO session is invalid or expired. Please start the sign-in flow again.' },
  /**
   * Google account email matches an existing password-account user.
   * The user must log in with their password and then link Google SSO from settings.
   * Never reveals that the email exists — same message is used for other conflicts.
   */
  SSO_EMAIL_CONFLICT:       { http: 409, message: 'An account with this email already exists using a different sign-in method.' },
  /**
   * A Google SSO user attempted to use a password login path.
   * The account has no password set and was created via SSO only.
   * The user must either use SSO or set a password via /auth/password first.
   */
  SSO_PASSWORD_LINK_REQUIRED: { http: 403, message: 'This account uses Google sign-in. Please continue with Google or set a password in your account settings.' },

  // ── RBAC ──────────────────────────────────────────────────────────────────
  FORBIDDEN_ROLE:           { http: 403, message: 'Your role does not permit this action.' },
  SSRF_BLOCKED:             { http: 403, message: 'The requested network destination is not allowed.' },

  // ── Consent (Rules §4) ────────────────────────────────────────────────────
  /**
   * Thrown by ConsentGuard when the subject's consent_state = 'not_invited'.
   * No data shown at all (PRD consent flow master).
   */
  CONSENT_NOT_GRANTED:      { http: 403, message: 'Individual data access requires developer consent.' },

  /**
   * Thrown by ConsentGuard when consent_state = 'paused'.
   * Historical data frozen; no new data served as individual data.
   */
  TRACKING_PAUSED:          { http: 403, message: 'Tracking is paused for this developer.' },

  /**
   * Thrown when a manager or admin tries to change a developer's consent.
   * Only the developer themselves may change their own consent (Rules §4.4.1).
   */
  CONSENT_SELF_ONLY:        { http: 403, message: 'Only the developer can change their own consent settings.' },

  /**
   * Thrown when an admin attempts to write (override) a developer's consent via
   * any endpoint. The release-blocking consent test matrix verifies this returns
   * 403 for every attempted admin consent modification path (Module 11.3).
   */
  CONSENT_ADMIN_OVERRIDE_FORBIDDEN: {
    http: 403,
    message: 'Admins cannot override a developer\'s consent decision. Only the developer can change their own consent.',
  },

  /**
   * Thrown by POST /memberships/:id/resend-consent-invitation when the membership
   * is not in a resendable state (status = 'active' or 'removed', or consent_state
   * is already 'individual_consent' / 'accepted_no_consent').
   * Resend is only valid when consent_state IN ('not_invited', 'pending').
   */
  CONSENT_RESEND_NOT_ELIGIBLE: {
    http: 409,
    message: 'Member is not eligible for a consent invitation resend. They may have already accepted.',
  },

  /**
   * Thrown when the admin tries to resend a consent invitation more than 3 times
   * in a single calendar day (UTC) for the same membership.
   * Tracked via audit_log count for action_type = 'consent.invitation_resent'.
   */
  CONSENT_RESEND_RATE_LIMITED: {
    http: 429,
    message: 'Consent invitation resend limit reached (3 per day). Try again tomorrow.',
  },

  // ── Invitations ───────────────────────────────────────────────────────────
  INVITATION_NOT_FOUND:     { http: 404, message: 'Invitation not found.' },
  INVITATION_EXPIRED:       { http: 410, message: 'Invitation link has expired. Request a new one.' },
  INVITATION_REVOKED:       { http: 410, message: 'This invitation has been revoked.' },
  INVITATION_ALREADY_ACCEPTED: { http: 409, message: 'Invitation has already been accepted.' },
  /**
   * Thrown when trying to create a new invitation for an email that already
   * has an active (pending) invitation or an active membership in the workspace.
   */
  INVITATION_CONFLICT:      { http: 409, message: 'An active invitation or membership already exists for this email.' },

  // ── Resources ─────────────────────────────────────────────────────────────
  NOT_FOUND:                { http: 404, message: 'Resource not found.' },
  WORKSPACE_NOT_FOUND:      { http: 404, message: 'Workspace not found.' },
  MEMBERSHIP_NOT_FOUND:     { http: 404, message: 'Membership not found.' },

  // ── Workspace (PRD §1.1) ──────────────────────────────────────────────────
  /**
   * Typed confirmation did not match the workspace name.
   * The admin must type the exact workspace name to confirm deletion.
   */
  WORKSPACE_DELETE_CONFIRMATION_MISMATCH: {
    http: 409,
    message: 'Confirmation text does not match the workspace name.',
  },
  /** Workspace is already soft-deleted (impossible via normal flow, guards against replays). */
  WORKSPACE_ALREADY_DELETED: { http: 410, message: 'This workspace has been deleted.' },
  /**
   * Workspace deletion blocked because it has an active or trialing Stripe subscription.
   * The admin must cancel the subscription before deleting the workspace (PRD §11.1).
   */
  CANNOT_DELETE_ACTIVE_SUBSCRIPTION: {
    http: 409,
    message: 'Cannot delete this workspace while it has an active subscription. Cancel the subscription first.',
  },
  /**
   * Typed confirmation did not match the workspace slug.
   * The admin must type the exact workspace slug to confirm deletion.
   */
  WORKSPACE_DELETE_SLUG_MISMATCH: {
    http: 409,
    message: 'Confirmation text does not match the workspace slug.',
  },
  /** Workspace is already in pending_delete state — cannot delete again. */
  WORKSPACE_PENDING_DELETE: {
    http: 409,
    message: 'This workspace is already scheduled for deletion.',
  },

  // ── Logo upload (PRD §1.1) ─────────────────────────────────────────────────
  /**
   * Uploaded file MIME type is not an accepted image format.
   * Accepted: image/jpeg, image/png, image/webp, image/gif
   */
  LOGO_FORMAT_INVALID:      { http: 400, message: 'Logo must be a JPEG, PNG, SVG, WEBP, or GIF image.' },
  /**
   * Uploaded file exceeds the maximum allowed logo size (2 MB).
   */
  LOGO_SIZE_EXCEEDED:       { http: 400, message: 'Logo file must not exceed 2 MB.' },

  // ── Integrations (PRD §1.4) ───────────────────────────────────────────────
  INTEGRATION_NOT_FOUND:     { http: 404, message: 'Integration not found.' },
  /** Workspace already has an active connection to this platform account. */
  INTEGRATION_ALREADY_CONNECTED: { http: 409, message: 'An active connection to this account already exists.' },
  /** Trying to use or modify an integration that has been disconnected. */
  INTEGRATION_DISCONNECTED:  { http: 410, message: 'This integration has been disconnected.' },
  /** OAuth CSRF state does not match or has expired / been consumed. */
  OAUTH_STATE_INVALID:       { http: 400, message: 'OAuth state is invalid, expired, or already used. Please start the connection flow again.' },
  /** GitLab PAT was rejected by the GitLab API (invalid token). */
  PAT_INVALID:               { http: 400, message: 'The Personal Access Token is invalid or has been revoked.' },
  /** GitLab PAT does not have the required `api` scope. */
  PAT_INSUFFICIENT_SCOPE:    { http: 403, message: 'The Personal Access Token requires the `api` scope.' },
  /** GitHub/GitLab token has expired or been revoked (detected by health check). */
  INTEGRATION_TOKEN_EXPIRED: { http: 401, message: 'The platform token has expired. Please reconnect the integration.' },
  /** GitHub or GitLab API returned an unexpected error. */
  PLATFORM_API_ERROR:        { http: 502, message: 'The platform API returned an error. Please try again.' },

  // ── Report schedule / Holidays / Leave (PRD §1.9) ────────────────────────
  /** Holiday not found or does not belong to this workspace. */
  HOLIDAY_NOT_FOUND:        { http: 404, message: 'Holiday not found.' },
  /** The workspace already has a holiday declared for this date. */
  HOLIDAY_ALREADY_EXISTS:   { http: 409, message: 'A holiday is already declared for this date. Delete the existing one before adding another.' },
  /** Leave entry not found or does not belong to this workspace. */
  LEAVE_ENTRY_NOT_FOUND:    { http: 404, message: 'Leave entry not found.' },
  /** Leave end_date is before start_date. */
  LEAVE_DATE_RANGE_INVALID: { http: 400, message: 'Leave end_date must be on or after start_date.' },

  // ── Exclusion rules (PRD §1.8) ───────────────────────────────────────────
  /** Exclusion rule not found or does not belong to this workspace. */
  EXCLUSION_RULE_NOT_FOUND: { http: 404, message: 'Exclusion rule not found.' },
  /**
   * A min_lines exclusion rule already exists for this scope
   * (workspace-global or per-repository).  Delete the existing rule first.
   * Details include { type, scope }.
   */
  EXCLUSION_RULE_CONFLICT:  { http: 409, message: 'A min_lines exclusion rule already exists for this scope. Delete the existing rule before creating a new one.' },

  // ── Dashboard layouts (PRD §7.1) ─────────────────────────────────────────
  LAYOUT_NOT_FOUND:         { http: 404, message: 'Dashboard layout not found.' },
  /** Layout name already exists for this user in this workspace. */
  LAYOUT_NAME_CONFLICT:     { http: 409, message: 'A layout with this name already exists.' },

  // ── Projects (PRD §1.7) ──────────────────────────────────────────────────
  PROJECT_NOT_FOUND:        { http: 404, message: 'Project not found.' },
  /** Project name already exists in this workspace. */
  PROJECT_NAME_CONFLICT:    { http: 409, message: 'A project with this name already exists in the workspace.' },
  /** Attempting to archive an already-archived project. */
  PROJECT_ALREADY_ARCHIVED: { http: 409, message: 'This project is already archived.' },
  /** Attempting to restore a project that is not archived or pending deletion. */
  PROJECT_NOT_ARCHIVED:     { http: 409, message: 'This project is active and does not need to be restored.' },
  /**
   * Project is in pending_delete state — mutating operations are blocked.
   * Admin must restore the project first.
   */
  PROJECT_PENDING_DELETE:   { http: 409, message: 'This project is scheduled for deletion. Restore it before making changes.' },
  /** Member is already assigned to this project. */
  PROJECT_MEMBER_ALREADY_EXISTS: { http: 409, message: 'This member is already assigned to the project.' },
  /** Member is not assigned to this project. */
  PROJECT_MEMBER_NOT_FOUND: { http: 404, message: 'This member is not assigned to the project.' },
  /** Repository is already assigned to this project. */
  PROJECT_REPO_ALREADY_EXISTS: { http: 409, message: 'This repository is already assigned to the project.' },
  /** Repository is not assigned to this project. */
  PROJECT_REPO_NOT_FOUND:   { http: 404, message: 'This repository is not assigned to the project.' },

  // ── Members / Git identities (PRD §1.6) ──────────────────────────────────
  GIT_IDENTITY_NOT_FOUND:   { http: 404, message: 'Git identity not found.' },
  /**
   * The platform handle is already linked to a different member in this workspace.
   * Details include { platform, handle } so the caller can surface which handle conflicts.
   */
  GIT_IDENTITY_CONFLICT:    { http: 409, message: 'This git handle is already linked to another member in this workspace.' },
  /**
   * The requested operation would leave the workspace with no active admin.
   * Admin role change and member removal both trigger this guard.
   */
  LAST_ADMIN_PROTECTION:    { http: 409, message: 'This workspace must have at least one admin. Transfer the admin role before making this change.' },
  /** Attempting to remove a member who is already removed. */
  MEMBER_ALREADY_REMOVED:   { http: 410, message: 'This member has already been removed from the workspace.' },
  /**
   * PATCH /memberships/:id: role change would leave the workspace without any admin.
   * Alias kept separate from LAST_ADMIN_PROTECTION so callers can distinguish
   * "remove" from "role-change" context in error messages.
   */
  CANNOT_ORPHAN_WORKSPACE_ADMIN: { http: 409, message: 'Cannot demote this admin: the workspace would have no remaining admin. Transfer the admin role first.' },
  /**
   * POST /memberships/:id/reinvite: the membership is not in a state where
   * reinvite makes sense (already active, already removed, or invitation has
   * not yet expired).
   */
  REINVITE_NOT_ELIGIBLE:    { http: 409, message: 'This member is not eligible for reinvite. They may already be active, removed, or their current invitation has not expired.' },
  /**
   * POST /workspaces/:id/transfer-admin: target user is not an active member
   * of this workspace and cannot receive the admin role.
   */
  TRANSFER_ADMIN_TARGET_NOT_MEMBER: { http: 404, message: 'The transfer target is not an active member of this workspace.' },
  /**
   * POST /workspaces/:id/transfer-admin: password re-verification failed.
   * Uses a generic message to avoid confirming whether the account exists.
   */
  PASSWORD_VERIFICATION_FAILED: { http: 403, message: 'Password verification failed.' },
  /** DELETE /leave/:id: the requesting user is not allowed to delete this leave entry. */
  LEAVE_DELETE_FORBIDDEN:   { http: 403, message: 'You do not have permission to delete this leave entry.' },
  /** GET or DELETE on a leave entry that does not exist in this workspace. */
  LEAVE_NOT_FOUND:          { http: 404, message: 'Leave entry not found.' },

  // ── Repositories (PRD §1.5) ───────────────────────────────────────────────
  REPOSITORY_NOT_FOUND:     { http: 404, message: 'Repository not found.' },
  /** Bot account identifier is already flagged in this workspace. */
  BOT_ACCOUNT_ALREADY_EXISTS: { http: 409, message: 'This identifier is already flagged as a bot account.' },
  BOT_ACCOUNT_NOT_FOUND:    { http: 404, message: 'Bot account not found.' },

  // ── Billing / plan gates ──────────────────────────────────────────────────
  FEATURE_NOT_IN_PLAN:      { http: 403, message: 'This feature is not available on your current plan.' },
  PLAN_LIMIT_DEVELOPERS:    { http: 403, message: 'Developer seat limit reached for your plan.' },
  /**
   * Workspace has reached the repository limit for its plan.
   * Details always include: { limit, current, upgrade_to }.
   * Rules §8.4.8: structured code + upgrade_to field; never crashes.
   */
  PLAN_LIMIT_REPOS:         { http: 403, message: 'Repository limit reached for your current plan.' },

  // ── Stripe / payment (Module 12.4) ───────────────────────────────────────
  /**
   * Thrown when the Stripe-Signature header on an incoming Stripe webhook
   * does not pass constructEvent() verification. Returns 401 with no body
   * (Rules §11.5.1 — no oracle details). Distinct from WEBHOOK_SECRET_INVALID
   * (Git webhooks) so monitoring can route alerts correctly.
   */
  STRIPE_SIGNATURE_INVALID: { http: 401, message: 'Stripe webhook signature validation failed.' },
  /**
   * Thrown when the workspace has no stripe_customer_id and a portal session
   * is requested. Admin must complete Checkout before accessing the portal.
   */
  STRIPE_NO_CUSTOMER:       { http: 409, message: 'No Stripe customer found for this workspace. Complete a Checkout session first.' },
  /**
   * Thrown when a Stripe API call fails after retries (circuit-open or
   * upstream 5xx). Details include { stripeCode } when available.
   * Rules §8.4.8: AI provider / Stripe outages degrade gracefully — never crash.
   */
  STRIPE_API_ERROR:         { http: 502, message: 'Payment provider unavailable. Please try again shortly.' },
  /**
   * Thrown when the workspace already has an active or trialing subscription
   * and a Checkout session is requested again without first canceling.
   */
  STRIPE_ALREADY_SUBSCRIBED: { http: 409, message: 'This workspace already has an active subscription.' },

  /**
   * Thrown when POST /subscription/start-trial is called on a workspace that
   * has already used its one free trial (trial_used=true), or whose plan is
   * not 'free' (already upgraded during or after trial).
   */
  TRIAL_ALREADY_USED: { http: 409, message: 'This workspace has already used its free trial.' },

  /**
   * Thrown when POST /subscription/start-trial is called on a workspace that
   * is on a paid plan (starter or growth via Stripe) — trial is not applicable.
   */
  TRIAL_NOT_ELIGIBLE: { http: 409, message: 'This workspace is not eligible for a trial.' },

  // ── Webhooks (PRD §2.1) ───────────────────────────────────────────────────
  /**
   * Thrown when the HMAC-SHA256 signature (GitHub) or secret token (GitLab)
   * on an incoming webhook payload does not match the stored secret.
   * Rules §11.5.1: signature validated before any side effect; failed validation
   * returns 401 with no details (to avoid oracle attacks).
   */
  WEBHOOK_SECRET_INVALID:    { http: 401, message: 'Webhook signature validation failed.' },

  /**
   * Thrown when the webhook row for a repository cannot be found or is not
   * in 'registered' state when a delivery arrives.
   */
  WEBHOOK_NOT_FOUND:         { http: 404, message: 'Webhook not found or not active for this repository.' },

  /**
   * Thrown when the platform API returns an error that prevents webhook
   * registration after all retry attempts are exhausted.
   */
  WEBHOOK_REGISTRATION_FAILED: { http: 502, message: 'Webhook registration failed after all retry attempts.' },

  // ── Event normalization / data normalization (PRD §2.2, §2.5) ──────────────
  /**
   * The raw event payload could not be parsed into a known internal event type.
   * The event is silently discarded (not an error the caller sees); this code
   * exists for internal error logging and the admin event-inspection endpoint.
   */
  EVENT_TYPE_UNSUPPORTED:   { http: 422, message: 'Event type is not supported by this version of DevPulse.' },

  /**
   * Thrown when the normalization worker cannot find the raw_events row by ID.
   * Indicates a race condition or stale job — safe to discard.
   */
  RAW_EVENT_NOT_FOUND:      { http: 404, message: 'Raw event not found.' },

  /**
   * Thrown by NormalizationService.linkUnresolvedAuthor when no matching row
   * exists in unresolved_authors for the given workspace + platform + identifier.
   * This can happen when the identifier was already linked, the admin typed it
   * incorrectly, or the row was cleaned up by a maintenance job.
   */
  UNRESOLVED_AUTHOR_NOT_FOUND: { http: 404, message: 'Unresolved author identifier not found. It may have already been linked or does not exist.' },

  // ── Data retention / storage (PRD §2.7) ──────────────────────────────────
  /**
   * Thrown by StorageStatsService.triggerRetention when a retention job for
   * the workspace is already in 'running' state.  The caller should wait for
   * the in-progress job to complete before re-triggering.
   */
  RETENTION_JOB_RUNNING:    { http: 409, message: 'A retention enforcement job is already running for this workspace.' },

  // ── Backfill (PRD §2.3) ───────────────────────────────────────────────────
  /**
   * Thrown when a non-terminal backfill job already exists for the repository.
   * The unique partial index (status NOT IN completed/failed/cancelled) enforces
   * one active job per repository at the DB level.
   */
  BACKFILL_ALREADY_RUNNING: { http: 409, message: 'A backfill job is already active for this repository.' },

  // ── Classification (PRD §2.6) ─────────────────────────────────────────────
  /**
   * Thrown when a commit UUID is not found or does not belong to the workspace.
   * Used by the admin override endpoint and the classification GET endpoint.
   */
  COMMIT_NOT_FOUND: { http: 404, message: 'Commit not found.' },

  /**
   * Thrown when the admin override body contains an unrecognised intent tag.
   * In practice Zod catches this first, but the code exists for direct service calls.
   */
  CLASSIFICATION_OVERRIDE_INVALID: {
    http: 422,
    message: 'Invalid classification tag. Must be one of: feature, bugfix, refactor, test, docs, chore.',
  },

  // ── Sync status (PRD §2.4) ────────────────────────────────────────────────
  /**
   * Thrown when a repository is not in monitored=true state and a sync
   * operation (resync, backfill) is requested for it.
   */
  REPOSITORY_NOT_MONITORED: { http: 422, message: 'Repository is not monitored. Enable monitoring before syncing.' },
  /**
   * Thrown when a backfill job UUID is not found or does not belong to the
   * workspace in the request path.
   */
  BACKFILL_NOT_FOUND:       { http: 404, message: 'Backfill job not found.' },

  // ── AI Insights Engine (PRD §4) ───────────────────────────────────────────
  /**
   * Thrown by AiGateService.assertAiAvailable() when
   * workspace_ai_settings.ai_enabled = FALSE, or the workspace's daily AI
   * cost cap has been reached.
   * Rules §9.11 / §8.4.8: AI outages and disabled-state must not block
   * reports — callers catch this and degrade by omitting AI sections rather
   * than failing the whole request.
   */
  AI_DISABLED: { http: 422, message: 'AI features are disabled for this workspace.' },

  /**
   * Thrown by the plan-tier gate when a Starter-plan workspace requests an
   * individual-level AI insight (developer insight, narrative, skill
   * profile). Starter = team-level insights only; Growth = full including
   * individual (per user instruction).
   * Details include { upgrade_to: 'growth' }.
   */
  AI_FEATURE_NOT_IN_PLAN: {
    http: 403,
    message: 'Individual-level AI insights require the Growth plan.',
  },

  /**
   * Thrown by the inbound rate-limit middleware on
   * POST /workspaces/:wsId/nl-query when a manager exceeds the per-membership
   * NL query rate limit (10/min or 50/day, PRD §4.7). Details include
   * { limit, windowSeconds, retryAfterSeconds }.
   */
  RATE_LIMITED: {
    http: 429,
    message: 'Rate limit exceeded. Please try again later.',
  },

  // ── Daily Report Engine (PRD §5.1) ────────────────────────────────────────
  /**
   * Thrown when a report UUID is not found or does not belong to the workspace.
   */
  REPORT_NOT_FOUND: { http: 404, message: 'Report not found.' },

  /**
   * Thrown by the admin regenerate endpoint when `to` is before `from`, or
   * the requested date range exceeds the 31-day maximum.
   */
  REPORT_DATE_RANGE_INVALID: {
    http: 400,
    message: 'Invalid report date range. `to` must be on or after `from`, and the range must not exceed 31 days.',
  },

  // ── Comparative views (PRD §7.5) ─────────────────────────────────────────
  /**
   * Thrown by /compare/developers when ANY developer in the requested set
   * lacks individual_consent. The entire comparison is rejected — never
   * partially fulfilled. `details.blocked_by` lists the membership IDs whose
   * consent state is blocking the comparison (Rules §4.2.1, PRD §7.5).
   */
  COMPARISON_CONSENT_BLOCKED: {
    http: 403,
    message: 'One or more developers in the comparison do not have individual consent. The comparison cannot be fulfilled.',
  },

  // ── Feature flags (PRD §11.1, §7.6) ─────────────────────────────────────
  /**
   * Thrown when a workspace feature flag disables a capability.
   * Currently used by the leaderboard (workspace_flags.leaderboard_enabled).
   */
  FEATURE_DISABLED: {
    http: 404,
    message: 'This feature is disabled for the workspace.',
  },

  // ── Personal Goals (PRD §9.4) ────────────────────────────────────────────
  /**
   * Thrown by GET/PATCH/DELETE /me/goals/:id when the goal does not exist
   * or belongs to a different membership.
   */
  GOAL_NOT_FOUND: {
    http: 404,
    message: 'Goal not found.',
  },

  /**
   * Thrown by PATCH /me/goals/:id when the request body attempts to change
   * the `kind` field.  Kind is immutable after creation.
   */
  GOAL_KIND_IMMUTABLE: {
    http: 400,
    message: 'Goal kind cannot be changed after creation.',
  },

  /**
   * Thrown by POST /me/goals when a non-abandoned goal of the same kind
   * already exists for the same period_start (UNIQUE partial index conflict).
   */
  GOAL_DUPLICATE: {
    http: 409,
    message: 'A goal of this kind already exists for the selected period.',
  },

  /**
   * Thrown by PATCH/DELETE /me/goals/:id when the goal is in
   * status='completed' or 'abandoned' and the operation requires 'active'.
   */
  GOAL_NOT_ACTIVE: {
    http: 409,
    message: 'This goal is no longer active and cannot be modified.',
  },

  // ── Kudos (PRD §9.5) ─────────────────────────────────────────────────────
  /**
   * Thrown when the giver and recipient membership IDs are the same.
   * Caught first at the Zod layer (refine), then re-thrown by the service as a
   * guard for direct service calls.
   */
  KUDOS_SELF_SEND: {
    http: 400,
    message: 'You cannot send kudos to yourself.',
  },

  /**
   * Thrown when the giver exceeds 50 kudos sent in the current workspace-local
   * calendar day.  Details include { limit: 50, given_today: N }.
   */
  KUDOS_RATE_LIMIT_EXCEEDED: {
    http: 429,
    message: 'Kudos rate limit exceeded. You can send a maximum of 50 kudos per day.',
  },

  /**
   * Thrown when target_ref does not resolve to a PR or commit in the workspace.
   */
  KUDOS_TARGET_NOT_FOUND: {
    http: 404,
    message: 'The referenced commit or pull request was not found in this workspace.',
  },

  // ── Transparency Mode (PRD §9.3) ─────────────────────────────────────────
  /**
   * Thrown when a flag note UUID is not found, already deleted, or does not
   * belong to the requesting developer's membership.
   */
  FLAG_NOTE_NOT_FOUND: { http: 404, message: 'Flag note not found.' },

  /**
   * Thrown by POST /me/transparency/notes when neither insight_id nor
   * anomaly_id is supplied, or when both are supplied simultaneously.
   */
  FLAG_NOTE_INVALID_TARGET: {
    http: 400,
    message: 'Exactly one of insight_id or anomaly_id must be provided.',
  },

  /**
   * Thrown when the insight_id in a flag note request does not exist or
   * does not belong to the requesting developer in this workspace.
   */
  INSIGHT_NOT_FOUND: { http: 404, message: 'Insight not found.' },

  // ── My Week in Code (PRD §9.2) ───────────────────────────────────────────
  /**
   * Developer has exceeded the 5 shares-per-day rate limit for share image
   * generation (POST /me/week-in-code/share).
   */
  WEEK_IN_CODE_SHARE_RATE_LIMIT: {
    http: 429,
    message: 'Share image rate limit reached. Maximum 5 shares per day.',
  },

  /**
   * No weekly narrative has been generated yet for this developer.
   * The ai.weekly_narrative worker runs on Friday evenings; a new workspace
   * may not have a narrative yet.
   */
  WEEKLY_NARRATIVE_NOT_FOUND: {
    http: 404,
    message: 'No weekly narrative found. Check back after the week ends.',
  },

  // ── Skill and Focus Profile (PRD §9.6) ──────────────────────────────────
  /**
   * Thrown when:
   *   (a) Developer reads /me/skill-profile but the weekly worker hasn't run yet.
   *   (b) Manager reads /dashboard/individual/:membershipId/skill-profile and
   *       the profile doesn't exist OR shared_with_manager=false.
   * Both cases surface as 404 — the manager must not know whether a profile
   * exists at all if the developer hasn't shared it (prevents enumeration).
   */
  SKILL_PROFILE_NOT_FOUND: {
    http: 404,
    message: 'Skill profile not found.',
  },

  // ── Anomaly Detection / Notification (PRD §8.5) ──────────────────────────
  /**
   * Thrown when an anomaly UUID is not found or does not belong to the
   * workspace in the request path.
   */
  ANOMALY_NOT_FOUND: { http: 404, message: 'Anomaly not found.' },

  /**
   * Thrown when POST /anomalies/:id/acknowledge is called on an anomaly that
   * is already acknowledged. Idempotent-replay guard, not a hard error in
   * spirit, but surfaced as 409 so the caller knows no state change occurred.
   */
  ANOMALY_ALREADY_ACKNOWLEDGED: { http: 409, message: 'This anomaly has already been acknowledged.' },

  // ── Notifications (PRD §10.1) ─────────────────────────────────────────────
  /**
   * The notification id does not exist or belongs to a different user.
   * Using 404 prevents id enumeration (Rules §8.2 — 404 covers "does not exist
   * OR caller is not allowed to know").
   */
  NOTIFICATION_NOT_FOUND:   { http: 404, message: 'Notification not found.' },
  SUBSCRIPTION_ALREADY_EXISTS: {
    http: 409,
    message: 'A subscription already exists for this user, project, and report type.',
  },

  /**
   * The push token id does not exist or belongs to a different user.
   */
  PUSH_TOKEN_NOT_FOUND:     { http: 404, message: 'Push token not found.' },

  /**
   * The notification type string is not in the NotificationType registry.
   * Thrown when a caller attempts to write a notification with an unrecognised type.
   */
  NOTIFICATION_TYPE_INVALID: { http: 400, message: 'Notification type is not valid.' },

  /**
   * The notification payload does not match the registered Zod schema for the type.
   * Thrown by the enqueue service when payload validation fails.
   */
  NOTIFICATION_PAYLOAD_INVALID: { http: 400, message: 'Notification payload is invalid for the given type.' },

  // ── Module 13.4 Shareable Snapshots ──────────────────────────────────────

  /**
   * Thrown when GET /snapshots/:token finds no matching row, or when a
   * workspace-scoped operation references a snapshot that doesn't exist or
   * belongs to a different workspace.
   * Returns 410 (not 404) because public snapshot endpoints must not distinguish
   * "never existed" from "expired/revoked" to avoid information leakage.
   */
  SNAPSHOT_NOT_FOUND: { http: 410, message: 'This snapshot link is no longer valid.' },

  /**
   * Thrown when a snapshot token is found but revoked_at IS NOT NULL or
   * expires_at <= now().  Status 410 per Backend Rules §8.2 (permanently gone).
   */
  SNAPSHOT_EXPIRED_OR_REVOKED: { http: 410, message: 'This snapshot link has expired or been revoked.' },

  /**
   * Thrown when PATCH /snapshots/:id/extend is called but extended_count >= 3.
   * Max 3 extensions are allowed per snapshot (PRD §13.4).
   */
  SNAPSHOT_EXTEND_LIMIT_REACHED: { http: 409, message: 'This snapshot has already been extended the maximum number of times (3).' },

  // ── Module 13.2 Export ────────────────────────────────────────────────────

  /**
   * Thrown when an export job ID does not exist in the workspace, or when a
   * non-admin manager requests a job that belongs to another user (RBAC — we
   * return 404 rather than 403 to avoid leaking existence).
   */
  EXPORT_JOB_NOT_FOUND: { http: 404, message: 'Export job not found.' },

  /**
   * Thrown when GET /exports/:id is called for a job whose status = 'expired'.
   * The artifact has been deleted by the cleanup worker; the row remains for audit.
   */
  EXPORT_JOB_EXPIRED: { http: 410, message: 'This export has expired. Please request a new export.' },

  /**
   * Thrown when the workspace plan does not include the capability required for
   * the requested export kind (Module 13.2 plan gating).
   * Details carry requiredCapability, currentPlan, and upgradeTo.
   */
  EXPORT_KIND_NOT_PERMITTED: { http: 403, message: 'Your current plan does not permit this export type.' },

  // ── Scheduled Exports (Module 13.3) ──────────────────────────────────────
  /**
   * Thrown by GET /scheduled-exports/:id, PATCH /scheduled-exports/:id,
   * and DELETE /scheduled-exports/:id when the row does not exist or does
   * not belong to the requesting workspace.
   */
  SCHEDULED_EXPORT_NOT_FOUND: { http: 404, message: 'Scheduled export not found.' },

  /**
   * Thrown when PATCH /scheduled-exports/:id attempts to change `kind` without
   * also providing an updated `scope` that matches the new kind, leaving the row
   * in an inconsistent state.
   * Details include { detail: string } explaining what is required.
   */
  SCHEDULED_EXPORT_KIND_NOT_ALLOWED: {
    http: 400,
    message: 'When changing kind, scope must also be updated to match the new kind.',
  },

  // ── Validation ────────────────────────────────────────────────────────────
  VALIDATION_ERROR:         { http: 400, message: 'Request validation failed.' },

  // ── GDPR / Privacy (PRD §14.6) ───────────────────────────────────────────
  /**
   * Thrown when a user tries to submit a second GDPR export request within 24 hours.
   * Rate limit: 1 export request per user per 24 hours.
   */
  GDPR_EXPORT_RATE_LIMITED: {
    http: 429,
    message: 'You may only request one data export every 24 hours. Please wait before submitting another request.',
  },
  /**
   * Thrown when a user tries to submit a second GDPR deletion request within 30 days.
   * Rate limit: 1 deletion request per user per 30 days (aligns with the 30-day SLA).
   */
  GDPR_DELETION_RATE_LIMITED: {
    http: 429,
    message: 'You may only request account deletion once every 30 days.',
  },
  /**
   * Typed confirmation text did not match the user's email exactly (case-sensitive).
   * Required to confirm GDPR deletion intent.
   */
  GDPR_DELETION_CONFIRMATION_MISMATCH: {
    http: 409,
    message: 'Confirmation text must exactly match your email address (case-sensitive).',
  },
  /** GDPR request not found or does not belong to the requesting user. */
  GDPR_REQUEST_NOT_FOUND: { http: 404, message: 'GDPR request not found.' },
  /** DPA version is not recognized or not a current version. */
  DPA_VERSION_INVALID: { http: 400, message: 'The specified DPA version is not recognized. Please use the version returned by GET /api/v1/legal/dpa.' },

  // ── Internal ──────────────────────────────────────────────────────────────
  INTERNAL_ERROR:           { http: 500, message: 'An unexpected error occurred.' },
} as const;

export type ErrorCode = keyof typeof ERROR_CODES;

// ---------------------------------------------------------------------------
// AppError base class
// ---------------------------------------------------------------------------

/**
 * Every thrown error in product code MUST be an AppError subclass (Rules §8.4.1).
 * Never throw raw `Error`, strings, or unstructured objects.
 *
 * @example
 * throw new AppError('INVITATION_EXPIRED', { invitationId: id });
 */
export class AppError extends Error {
  public readonly code:    ErrorCode;
  public readonly status:  number;
  public readonly details: Record<string, unknown>;

  constructor(code: ErrorCode, details: Record<string, unknown> = {}) {
    super(ERROR_CODES[code].message);
    this.name    = 'AppError';
    this.code    = code;
    this.status  = ERROR_CODES[code].http;
    this.details = details;
  }
}

/**
 * Builds the standard error response envelope (Rules §8.4.4).
 *
 * @example
 * res.status(err.status).json(buildErrorEnvelope(err, correlationId));
 */
export function buildErrorEnvelope(
  err: AppError,
  correlationId: string,
): { error: { code: string; message: string; details: Record<string, unknown>; correlationId: string } } {
  return {
    error: {
      code:          err.code,
      message:       err.message,
      details:       err.details,
      correlationId,
    },
  };
}
