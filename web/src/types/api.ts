/**
 * TypeScript types for the DevPulse frontend API.
 *
 * These mirror the response/request shapes documented in docs/frontend-api.md
 * and the Zod schemas in src/modules/* of the backend. The backend is the
 * source of truth; server responses are treated as authoritative.
 */

// ---------------------------------------------------------------------------
// Common / envelopes
// ---------------------------------------------------------------------------

export type WorkspaceRole = 'admin' | 'manager' | 'developer';
export type MembershipStatus = 'invited' | 'active' | 'removed';
export type ConsentState =
  | 'not_invited'
  | 'pending'
  | 'accepted_no_consent'
  | 'individual_consent'
  | 'paused';
export type ProjectStatus = 'active' | 'archived' | 'pending_delete';
export type Platform = 'github' | 'gitlab';

export interface ApiError {
  code: string;
  message: string;
  details?: Record<string, unknown> | null;
  correlationId?: string;
}

export interface ApiErrorEnvelope {
  error: ApiError;
}

export interface Paginated<T> {
  items: T[];
  nextCursor: string | null;
}

// ---------------------------------------------------------------------------
// Auth & account
// ---------------------------------------------------------------------------

export interface NotificationPrefs {
  channels: ('email' | 'in_app')[];
  quiet_hours_enabled: boolean;
  quiet_hours_start: string | null;
  quiet_hours_end: string | null;
  frequency: 'immediate' | 'batched';
}

export interface PasswordPolicyResponse {
  minLength: number;
  maxLength: number;
  requiresUppercase: boolean;
  requiresDigit: boolean;
  requiresSpecialChar: boolean;
  disallowLastN: number;
  resetLinkExpiryMinutes: number;
  magicLinkExpiryMinutes: number;
}

export interface MembershipSummary {
  membership_id: string;
  workspace_id: string;
  workspace_name: string;
  workspace_slug: string;
  workspace_logo_url: string | null;
  workspace_timezone: string;
  role: WorkspaceRole;
}

export interface UserProfileResponse {
  id: string;
  email: string;
  full_name: string;
  role_label: string | null;
  notification_prefs: NotificationPrefs;
  has_password: boolean;
  sso_provider: string | null;
  totp_enabled: boolean;
  created_at: string;
  updated_at: string;
  memberships: MembershipSummary[];
}

export interface AuthSuccessResponse {
  session_token: string;
  user: UserProfileResponse;
}

export interface RegisterBody {
  email: string;
  full_name: string;
  password: string;
  role_label?: string;
  notification_prefs?: Partial<NotificationPrefs>;
  remember_me?: boolean;
}

export interface LoginBody {
  email: string;
  password: string;
  remember_me?: boolean;
}

export interface UpdateProfileBody {
  full_name?: string;
  role_label?: string | null;
  notification_prefs?: Partial<NotificationPrefs>;
}

export interface ChangePasswordBody {
  current_password?: string;
  new_password: string;
}

/** Session info as returned by GET /me/sessions (best-effort; not mounted in
 * the local dev bootstrap, so callers must tolerate unavailability). */
export interface SessionInfo {
  id: string;
  deviceLabel: string | null;
  parsedPlatform: string | null;
  parsedLocation: string | null;
  ip: string | null;
  userAgent: string | null;
  createdAt: string;
  lastActive: string;
  expiresAt: string;
  isCurrent: boolean;
}

export interface SessionsResponse {
  sessions: SessionInfo[];
}

// ---------------------------------------------------------------------------
// Workspaces
// ---------------------------------------------------------------------------

export interface WorkspaceResponse {
  id: string;
  slug: string;
  name: string;
  timezone: string;
  industry_tag: string | null;
  logo_url: string | null;
  retention_months: number;
  working_days: number[];
  daily_report_time: string;
  weekly_digest_day: number;
  report_channels: string[];
  weekend_skip: boolean;
  pseudonymise: boolean;
  created_at: string;
  updated_at: string;
}

export interface WorkspaceListItem extends WorkspaceResponse {
  membership_id: string;
  my_role: WorkspaceRole;
}

export type CreateWorkspaceResponse = WorkspaceResponse & {
  membership_id: string;
  my_role: 'admin';
};

export interface CreateWorkspaceBody {
  name: string;
  timezone: string;
  industry_tag?: string;
}

export interface UpdateWorkspaceBody {
  name?: string;
  timezone?: string;
  industry_tag?: string | null;
  retention_months?: number;
  working_days?: number[];
  daily_report_time?: string;
  weekly_digest_day?: number;
  report_channels?: ('email' | 'in_app')[];
  weekend_skip?: boolean;
  pseudonymise?: boolean;
}

export interface WorkspaceFlags {
  leaderboardEnabled: boolean;
  developerCardEnabled: boolean;
  pseudonymiseNames: boolean;
  updatedAt: string | null;
}

export interface WorkspaceSettingsResponse extends WorkspaceResponse {
  status: 'active' | 'pending_delete';
  delete_at: string | null;
  my_role: WorkspaceRole;
  flags: WorkspaceFlags;
  holiday_count_this_year: number;
}

export interface PatchWorkspaceFlagsBody {
  pseudonymiseNames?: boolean;
  leaderboardEnabled?: boolean;
  developerCardEnabled?: boolean;
}

export interface WorkspaceFlagsResponse {
  workspaceId: string;
  flags: WorkspaceFlags;
}

// ---------------------------------------------------------------------------
// Projects
// ---------------------------------------------------------------------------

export interface ProjectResponse {
  id: string;
  workspace_id: string;
  name: string;
  description: string | null;
  status: ProjectStatus;
  delete_at: string | null;
  archived_at: string | null;
  member_count: number;
  repo_count: number;
  created_at: string;
  updated_at: string;
}

export interface ProjectListResponse extends Paginated<ProjectResponse> {}

export interface CreateProjectBody {
  name: string;
  description?: string;
}

export interface UpdateProjectBody {
  name?: string;
  description?: string | null;
}

export interface AddProjectMemberBody {
  membership_id: string;
}

export interface AddProjectRepoBody {
  repository_id: string;
}

export interface ProjectMemberResponse {
  project_id: string;
  membership_id: string;
  user_id: string;
  role: WorkspaceRole;
  membership_status: 'active' | 'invited' | 'removed';
  full_name: string | null;
  email: string | null;
  added_by: string;
  added_at: string;
}

export interface ProjectRepoResponse {
  project_id: string;
  repository_id: string;
  platform: Platform;
  repository_name: string;
  repository_description: string | null;
  html_url: string | null;
  is_archived: boolean;
  monitored: boolean;
  repository_health: 'healthy' | 'degraded' | 'failed';
  added_by: string;
  added_at: string;
}

export interface ListProjectsQuery {
  status?: ProjectStatus;
  cursor?: string;
  page_size?: number;
}

// ---------------------------------------------------------------------------
// Members
// ---------------------------------------------------------------------------

export interface PlatformUsername {
  id: string;
  platform: Platform;
  handle: string;
  external_user_id: string | null;
}

export interface MemberDetailResponse {
  membership_id: string;
  workspace_id: string;
  user_id: string;
  full_name: string;
  email: string | null;
  role: WorkspaceRole;
  status: MembershipStatus;
  admin_notes: string | null;
  joined_at: string;
  removed_at: string | null;
  consent_state: ConsentState | null;
  metrics_consent: boolean;
  ai_narrative_consent: boolean;
  invited_at: string | null;
  accepted_at: string | null;
  consent_granted_at: string | null;
  paused_at: string | null;
  consent_updated_at: string | null;
  last_active_at: string | null;
  platform_usernames: PlatformUsername[];
}

export interface MemberListResponse extends Paginated<MemberDetailResponse> {}

export interface MemberListQuery {
  role?: WorkspaceRole;
  status?: MembershipStatus;
  consent_state?: ConsentState;
  hasLinkedIdentities?: boolean;
  cursor?: string;
  limit?: number;
}

export interface PatchMemberBody {
  role?: WorkspaceRole;
  adminNotes?: string | null;
}

export interface PatchMemberResponse {
  membership_id: string;
  workspace_id: string;
  user_id: string;
  role: WorkspaceRole;
  status: MembershipStatus;
  admin_notes: string | null;
  updated_at: string;
}

export interface RemoveMemberResponse {
  membership_id: string;
  workspace_id: string;
  user_id: string;
  role: WorkspaceRole;
  status: 'removed';
  removed_at: string;
}

export interface ReinviteResponse {
  membership_id: string;
  email: string | null;
  role: WorkspaceRole;
  expires_at: string;
  resent_count: number;
}

export interface TransferAdminBody {
  toMembershipId: string;
  newRole: 'manager' | 'developer';
  currentPassword: string;
}

export interface TransferAdminResponse {
  new_admin_membership_id: string;
  former_admin_membership_id: string;
  new_admin_role: 'admin';
  former_admin_role: 'manager' | 'developer';
}

export interface CreateLeaveBody {
  startDate: string;
  endDate: string;
  reason?: string;
}

export interface LeaveEntryResponse {
  id: string;
  membership_id: string;
  workspace_id: string;
  start_date: string;
  end_date: string;
  reason: string | null;
  logged_by: string;
  created_at: string;
}

export interface LeaveListResponse {
  items: LeaveEntryResponse[];
}

export interface GitIdentityResponse {
  id: string;
  workspace_id: string;
  membership_id: string;
  platform: Platform;
  handle: string;
  external_user_id: string | null;
  created_at: string;
}

export interface AddGitIdentityBody {
  platform: Platform;
  handle: string;
  external_user_id?: string;
}

// ---------------------------------------------------------------------------
// Consent (developer self-service)
// ---------------------------------------------------------------------------

export interface ConsentStateResponse {
  membership_id: string;
  state: ConsentState;
  metrics_consent: boolean;
  ai_narrative_consent: boolean;
  invited_at: string | null;
  accepted_at: string | null;
  consent_granted_at: string | null;
  paused_at: string | null;
  updated_at: string;
}

export interface UpdateConsentBody {
  action: 'pause' | 'resume' | 'update';
  metrics_consent?: boolean;
  ai_narrative_consent?: boolean;
}

// ---------------------------------------------------------------------------
// Consent management (admin view)
// ---------------------------------------------------------------------------

export interface ConsentSummary {
  not_invited: number;
  pending: number;
  accepted_no_consent: number;
  individual_consent: number;
  paused: number;
}

export interface ConsentListItem {
  membership_id: string;
  user_id: string;
  full_name: string;
  email: string | null;
  role: WorkspaceRole;
  membership_status: MembershipStatus;
  member_since: string;
  consent_state: ConsentState;
  metrics_consent: boolean;
  ai_narrative_consent: boolean;
  consent_granted_at: string | null;
  paused_at: string | null;
  consent_last_updated_at: string | null;
  invitation_sent_at: string | null;
  invitation_accepted_at: string | null;
  invitation_resent_count: number;
  invitation_resent_at: string | null;
}

export interface ConsentListResponse {
  summary: ConsentSummary;
  items: ConsentListItem[];
  nextCursor: string | null;
}

export interface ConsentListQuery {
  state?: ConsentState;
  cursor?: string;
  limit?: number;
}

export interface ResendConsentInvitationResponse {
  membership_id: string;
  email: string | null;
  expires_at: string;
  resent_count: number;
  resent_at: string;
}

export interface ConsentAuditEntry {
  audit_id: number;
  action_type: string;
  actor_user_id: string | null;
  actor_full_name: string | null;
  prior_state: Record<string, unknown> | null;
  new_state: Record<string, unknown> | null;
  metadata: Record<string, unknown>;
  created_at: string;
}

export interface ConsentAuditTimelineResponse {
  membership_id: string;
  items: ConsentAuditEntry[];
}

// ---------------------------------------------------------------------------
// Invitations
// ---------------------------------------------------------------------------

export interface InvitationResponse {
  id: string;
  workspace_id: string;
  email: string | null;
  role: WorkspaceRole;
  status: 'pending' | 'accepted' | 'revoked' | 'expired';
  expires_at: string;
  resent_count: number;
  resent_at: string | null;
  accepted_at: string | null;
  revoked_at: string | null;
  created_at: string;
}

export interface InvitationListResponse extends Paginated<InvitationResponse> {}

export interface SingleInvitation {
  email: string;
  role: WorkspaceRole;
}

export type CreateInvitationBody = SingleInvitation | SingleInvitation[];

export interface BulkInviteRowResult {
  ok: boolean;
  email: string | null;
  data?: InvitationResponse;
  code?: string;
  message?: string;
}

export interface BulkInviteResponse {
  results: BulkInviteRowResult[];
}

export interface AcceptInvitationBody {
  token: string;
  metrics_consent: boolean;
  ai_narrative_consent: boolean;
  full_name?: string;
  password?: string;
}

export interface AcceptInvitationResponse {
  membership_id: string;
  workspace_id: string;
  role: WorkspaceRole;
  consent_state: 'accepted_no_consent' | 'individual_consent';
  metrics_consent: boolean;
  ai_narrative_consent: boolean;
  session_token: string;
}

// ---------------------------------------------------------------------------
// Dashboard (team, anonymous aggregates)
// ---------------------------------------------------------------------------

export interface BusFactorTrendPoint {
  date: string;
  bus_factor: number | null;
}

export interface CommitIntentDistribution {
  feature: number;
  bugfix: number;
  refactor: number;
  test: number;
  docs: number;
  chore: number;
  unclassified: number;
}

export interface TeamKpiResponse {
  from: string;
  to: string;
  project_id: string | null;
  total_commits: number;
  total_lines_changed: number;
  active_days_percentage: number;
  bus_factor_trend: BusFactorTrendPoint[];
  collaboration_density_score: number | null;
  avg_pr_cycle_time_seconds: number | null;
  pr_merge_rate: number | null;
  team_commit_context_score_average: number | null;
  eligible_ccs_developer_count: number;
  commit_intent_distribution: CommitIntentDistribution;
}

export interface TodayPulseInsightItem {
  id: string;
  type: string;
  severity: 'info' | 'warning' | 'critical';
  body: string;
  confidence: 'high' | 'medium' | 'low';
}

export interface TodayPulseResponse {
  date: string;
  insights: TodayPulseInsightItem[];
  narrative: string | null;
  narrative_confidence: 'ai' | 'unavailable';
  generated_at: string;
}
