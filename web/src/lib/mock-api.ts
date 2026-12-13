/**
 * Mock API responses for DEMO_MODE.
 * Every exported function mirrors the shape the real API returns so pages
 * render with realistic data instead of error states.
 */

import type {
  ConsentListResponse,
  ConsentStateResponse,
  ConsentAuditTimelineResponse,
  InvitationListResponse,
  LeaveListResponse,
  MemberDetailResponse,
  MemberListResponse,
  ProjectListResponse,
  ProjectMemberResponse,
  ProjectRepoResponse,
  ProjectResponse,
  TeamKpiResponse,
  TodayPulseResponse,
  UserProfileResponse,
  WorkspaceListItem,
  WorkspaceSettingsResponse,
  WorkspaceFlagsResponse,
} from '@/types/api';

// ── Helpers ──────────────────────────────────────────────────────────────────

function iso(daysAgo = 0): string {
  const d = new Date();
  d.setDate(d.getDate() - daysAgo);
  return d.toISOString();
}
function date(daysAgo = 0): string {
  return iso(daysAgo).slice(0, 10);
}
function uuid(seed: string): string {
  // deterministic-looking UUID from a seed string
  let h = 5381;
  for (let i = 0; i < seed.length; i++) h = ((h << 5) + h) ^ seed.charCodeAt(i);
  const hex = Math.abs(h).toString(16).padStart(8, '0').repeat(4).slice(0, 32);
  return `${hex.slice(0,8)}-${hex.slice(8,12)}-4${hex.slice(13,16)}-8${hex.slice(16,20)}-${hex.slice(20,32)}`;
}

export const MOCK_USER_PROFILE: UserProfileResponse = {
  id: 'mock-user-id-0001',
  email: 'alice@acme.com',
  full_name: 'Alice Nguyen',
  role_label: 'Engineering Manager',
  notification_prefs: {
    channels: ['email', 'in_app'],
    quiet_hours_enabled: false,
    quiet_hours_start: null,
    quiet_hours_end: null,
    frequency: 'immediate',
  },
  has_password: true,
  sso_provider: null,
  totp_enabled: false,
  created_at: '2024-01-15T09:00:00.000Z',
  updated_at: '2024-06-01T12:00:00.000Z',
  memberships: [
    {
      membership_id: 'mock-membership-id-0001',
      workspace_id: 'mock-workspace-id-0001',
      workspace_name: 'Acme Engineering',
      workspace_slug: 'acme-engineering',
      workspace_logo_url: null,
      workspace_timezone: 'Asia/Calcutta',
      role: 'admin',
    },
    {
      membership_id: 'mock-membership-id-0002',
      workspace_id: 'mock-workspace-id-0002',
      workspace_name: 'Platform Team',
      workspace_slug: 'platform-team',
      workspace_logo_url: null,
      workspace_timezone: 'America/New_York',
      role: 'manager',
    },
  ],
};

// ── Workspaces ────────────────────────────────────────────────────────────────

export const MOCK_WORKSPACES: WorkspaceListItem[] = [
  {
    id: 'mock-workspace-id-0001',
    slug: 'acme-engineering',
    name: 'Acme Engineering',
    timezone: 'Asia/Calcutta',
    industry_tag: 'fintech',
    logo_url: null,
    retention_months: 12,
    working_days: [1, 2, 3, 4, 5],
    daily_report_time: '09:00',
    weekly_digest_day: 5,
    report_channels: ['email', 'in_app'],
    weekend_skip: true,
    pseudonymise: false,
    created_at: iso(180),
    updated_at: iso(5),
    membership_id: 'mock-membership-id-0001',
    my_role: 'admin',
  },
  {
    id: 'mock-workspace-id-0002',
    slug: 'platform-team',
    name: 'Platform Team',
    timezone: 'America/New_York',
    industry_tag: 'saas',
    logo_url: null,
    retention_months: 6,
    working_days: [1, 2, 3, 4, 5],
    daily_report_time: '08:30',
    weekly_digest_day: 5,
    report_channels: ['in_app'],
    weekend_skip: false,
    pseudonymise: false,
    created_at: iso(90),
    updated_at: iso(2),
    membership_id: 'mock-membership-id-0002',
    my_role: 'manager',
  },
];

export function createMockWorkspace(input: {
  name: string;
  timezone: string;
  industry_tag?: string;
}): WorkspaceListItem {
  const id = uuid(`workspace-${Date.now()}-${Math.random()}`);
  const now = new Date().toISOString();
  const workspace: WorkspaceListItem = {
    id,
    slug: input.name.toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, ''),
    name: input.name,
    timezone: input.timezone,
    industry_tag: input.industry_tag ?? null,
    logo_url: null,
    retention_months: 12,
    working_days: [1, 2, 3, 4, 5],
    daily_report_time: '09:00',
    weekly_digest_day: 5,
    report_channels: ['email', 'in_app'],
    weekend_skip: true,
    pseudonymise: false,
    created_at: now,
    updated_at: now,
    membership_id: uuid(`membership-${id}`),
    my_role: 'admin',
  };
  MOCK_WORKSPACES.unshift(workspace);
  MOCK_USER_PROFILE.memberships.push({
    membership_id: workspace.membership_id,
    workspace_id: workspace.id,
    workspace_name: workspace.name,
    workspace_slug: workspace.slug,
    workspace_logo_url: workspace.logo_url,
    workspace_timezone: workspace.timezone,
    role: workspace.my_role,
  });
  return workspace;
}

export function mockWorkspaceSettings(id: string): WorkspaceSettingsResponse {
  const base = MOCK_WORKSPACES.find((w) => w.id === id) ?? MOCK_WORKSPACES[0];
  return {
    ...base,
    my_role: base.my_role,
    status: 'active',
    delete_at: null,
    flags: {
      leaderboardEnabled: true,
      developerCardEnabled: true,
      pseudonymiseNames: false,
      updatedAt: iso(10),
    },
    holiday_count_this_year: 12,
  };
}

// ── Members ───────────────────────────────────────────────────────────────────

const RAW_MEMBERS = [
  { name: 'Alice Nguyen',   email: 'alice@acme.com',   role: 'admin'     as const, consent: 'individual_consent' as const,   metrics: true,  ai: true  },
  { name: 'Bob Smith',      email: 'bob@acme.com',     role: 'manager'   as const, consent: 'individual_consent' as const,   metrics: true,  ai: false },
  { name: 'Carol Chen',     email: 'carol@acme.com',   role: 'developer' as const, consent: 'individual_consent' as const,   metrics: true,  ai: true  },
  { name: 'David Kim',      email: 'david@acme.com',   role: 'developer' as const, consent: 'accepted_no_consent' as const,  metrics: false, ai: false },
  { name: 'Eva Patel',      email: 'eva@acme.com',     role: 'developer' as const, consent: 'paused' as const,              metrics: false, ai: false },
  { name: 'Frank Okafor',   email: 'frank@acme.com',   role: 'developer' as const, consent: 'pending' as const,             metrics: false, ai: false },
  { name: 'Grace Liu',      email: 'grace@acme.com',   role: 'developer' as const, consent: 'not_invited' as const,         metrics: false, ai: false },
];

export const MOCK_MEMBERS: MemberDetailResponse[] = RAW_MEMBERS.map((m, i) => ({
  membership_id:        uuid(`member-${i}`),
  workspace_id:         'mock-workspace-id-0001',
  user_id:              uuid(`user-${i}`),
  full_name:            m.name,
  email:                m.email,
  role:                 m.role,
  status:               'active' as const,
  admin_notes:          i === 0 ? 'Team lead for payments squad' : null,
  joined_at:            iso(180 - i * 20),
  removed_at:           null,
  consent_state:        m.consent,
  metrics_consent:      m.metrics,
  ai_narrative_consent: m.ai,
  invited_at:           iso(200 - i * 20),
  accepted_at:          iso(190 - i * 20),
  consent_granted_at:   m.metrics ? iso(185 - i * 20) : null,
  paused_at:            m.consent === 'paused' ? iso(5) : null,
  consent_updated_at:   iso(10 - i),
  last_active_at:       iso(i),
  platform_usernames:   i < 3 ? [{ id: uuid(`git-${i}`), platform: 'github' as const, handle: m.name.toLowerCase().split(' ')[0], external_user_id: null }] : [],
}));

export function mockMemberList(): MemberListResponse {
  return { items: MOCK_MEMBERS, nextCursor: null };
}

export function mockMemberDetail(id: string): MemberDetailResponse {
  return MOCK_MEMBERS.find((m) => m.membership_id === id) ?? MOCK_MEMBERS[0];
}

// ── Invitations ───────────────────────────────────────────────────────────────

export function mockInvitations(): InvitationListResponse {
  return {
    items: [
      {
        id: uuid('inv-1'),
        workspace_id: 'mock-workspace-id-0001',
        email: 'newdev@acme.com',
        role: 'developer',
        status: 'pending',
        expires_at: iso(-3), // expired — interesting edge case to show
        resent_count: 1,
        resent_at: iso(7),
        accepted_at: null,
        revoked_at: null,
        created_at: iso(14),
      },
      {
        id: uuid('inv-2'),
        workspace_id: 'mock-workspace-id-0001',
        email: 'manager2@acme.com',
        role: 'manager',
        status: 'accepted',
        expires_at: iso(-10),
        resent_count: 0,
        resent_at: null,
        accepted_at: iso(20),
        revoked_at: null,
        created_at: iso(25),
      },
    ],
    nextCursor: null,
  };
}

// ── Projects ──────────────────────────────────────────────────────────────────

const RAW_PROJECTS = [
  { name: 'Payments API',      desc: 'Handles all payment flows including checkout, refunds, and disputes.',    repos: 3, members: 4 },
  { name: 'Auth Service',      desc: 'Identity, SSO, MFA, and session management.',                            repos: 2, members: 3 },
  { name: 'Data Pipeline',     desc: 'Ingestion, normalisation, and aggregation of raw engineering metrics.',  repos: 5, members: 5 },
  { name: 'Mobile App',        desc: 'React Native app for iOS and Android.',                                  repos: 1, members: 6 },
  { name: 'Admin Dashboard',   desc: null,                                                                     repos: 2, members: 2 },
];

export const MOCK_PROJECTS: ProjectResponse[] = RAW_PROJECTS.map((p, i) => ({
  id:           uuid(`project-${i}`),
  workspace_id: 'mock-workspace-id-0001',
  name:         p.name,
  description:  p.desc,
  status:       'active' as const,
  delete_at:    null,
  archived_at:  null,
  member_count: p.members,
  repo_count:   p.repos,
  created_at:   iso(120 - i * 15),
  updated_at:   iso(i * 2),
}));

export function mockProjectList(): ProjectListResponse {
  return { items: MOCK_PROJECTS, nextCursor: null };
}

export function mockProjectDetail(id: string): ProjectResponse {
  return MOCK_PROJECTS.find((p) => p.id === id) ?? MOCK_PROJECTS[0];
}

export function mockProjectMembers(projectId: string): { items: ProjectMemberResponse[] } {
  const count = MOCK_PROJECTS.find((p) => p.id === projectId)?.member_count ?? 2;
  return {
    items: MOCK_MEMBERS.slice(0, count).map((m) => ({
      project_id:        projectId,
      membership_id:     m.membership_id,
      user_id:           m.user_id,
      role:              m.role,
      membership_status: 'active' as const,
      full_name:         m.full_name,
      email:             m.email,
      added_by:          MOCK_MEMBERS[0].membership_id,
      added_at:          iso(60),
    })),
  };
}

export function mockProjectRepos(projectId: string): { items: ProjectRepoResponse[] } {
  const platforms: ('github' | 'gitlab')[] = ['github', 'gitlab', 'github'];
  const count = MOCK_PROJECTS.find((p) => p.id === projectId)?.repo_count ?? 1;
  return {
    items: Array.from({ length: Math.min(count, 3) }, (_, i) => ({
      project_id:             projectId,
      repository_id:          uuid(`repo-${projectId}-${i}`),
      platform:               platforms[i % 3],
      repository_name:        `acme/${['payments-core', 'auth-service', 'data-pipeline', 'mobile', 'admin-ui'][i % 5]}`,
      repository_description: 'Core service repository',
      html_url:               `https://github.com/acme/repo-${i}`,
      is_archived:            false,
      monitored:              true,
      repository_health:      'healthy' as const,
      added_by:               MOCK_MEMBERS[0].membership_id,
      added_at:               iso(55),
    })),
  };
}

// ── Consent ───────────────────────────────────────────────────────────────────

export function mockConsentStates(): ConsentListResponse {
  const counts = { not_invited: 1, pending: 1, accepted_no_consent: 1, individual_consent: 3, paused: 1 };
  return {
    summary: counts,
    items: MOCK_MEMBERS.map((m) => ({
      membership_id:            m.membership_id,
      user_id:                  m.user_id,
      full_name:                m.full_name ?? '',
      email:                    m.email,
      role:                     m.role,
      membership_status:        m.status,
      member_since:             m.joined_at,
      consent_state:            m.consent_state ?? 'not_invited',
      metrics_consent:          m.metrics_consent,
      ai_narrative_consent:     m.ai_narrative_consent,
      consent_granted_at:       m.consent_granted_at,
      paused_at:                m.paused_at,
      consent_last_updated_at:  m.consent_updated_at,
      invitation_sent_at:       m.invited_at,
      invitation_accepted_at:   m.accepted_at,
      invitation_resent_count:  0,
      invitation_resent_at:     null,
    })),
    nextCursor: null,
  };
}

export function mockMyConsent(membershipId: string): ConsentStateResponse {
  const m = MOCK_MEMBERS.find((x) => x.membership_id === membershipId) ?? MOCK_MEMBERS[0];
  return {
    membership_id:        m.membership_id,
    state:                m.consent_state ?? 'accepted_no_consent',
    metrics_consent:      m.metrics_consent,
    ai_narrative_consent: m.ai_narrative_consent,
    invited_at:           m.invited_at,
    accepted_at:          m.accepted_at,
    consent_granted_at:   m.consent_granted_at,
    paused_at:            m.paused_at,
    updated_at:           m.consent_updated_at ?? iso(1),
  };
}

export function mockConsentAudit(membershipId: string): ConsentAuditTimelineResponse {
  return {
    membership_id: membershipId,
    items: [
      {
        audit_id:        1,
        action_type:     'consent.accepted',
        actor_user_id:   uuid(`user-audit-${membershipId}`),
        actor_full_name: 'Alice Nguyen',
        prior_state:     null,
        new_state:       { state: 'accepted_no_consent', metrics_consent: false, ai_narrative_consent: false },
        metadata:        { metrics_consent: false, ai_narrative_consent: false },
        created_at:      iso(60),
      },
      {
        audit_id:        2,
        action_type:     'consent.update',
        actor_user_id:   uuid(`user-audit-${membershipId}`),
        actor_full_name: 'Alice Nguyen',
        prior_state:     { state: 'accepted_no_consent', metrics_consent: false, ai_narrative_consent: false },
        new_state:       { state: 'individual_consent',  metrics_consent: true,  ai_narrative_consent: false },
        metadata:        { action: 'update' },
        created_at:      iso(30),
      },
    ],
  };
}

export function mockLeave(): LeaveListResponse {
  return {
    items: [
      {
        id:            uuid('leave-1'),
        membership_id: MOCK_MEMBERS[0].membership_id,
        workspace_id:  'mock-workspace-id-0001',
        start_date:    date(14),
        end_date:      date(10),
        reason:        'Annual leave',
        logged_by:     MOCK_MEMBERS[0].user_id,
        created_at:    iso(20),
      },
    ],
  };
}

// ── Dashboard ─────────────────────────────────────────────────────────────────

export function mockTeamKpis(from: string, to: string): TeamKpiResponse {
  // Build a 30-point bus factor trend
  const days = Math.min(Math.round((Date.parse(to) - Date.parse(from)) / 86400000) + 1, 60);
  const trend = Array.from({ length: days }, (_, i) => {
    const d = new Date(Date.parse(from) + i * 86400000);
    return {
      date:       d.toISOString().slice(0, 10),
      bus_factor: d.getDay() === 0 || d.getDay() === 6 ? null : 2 + (i % 3),
    };
  });

  return {
    from, to,
    project_id: null,
    total_commits:               847,
    total_lines_changed:         42381,
    active_days_percentage:      71.4,
    bus_factor_trend:            trend,
    collaboration_density_score: 0.68,
    avg_pr_cycle_time_seconds:   79200, // 22 hours
    pr_merge_rate:               0.84,
    team_commit_context_score_average: 7.2,
    eligible_ccs_developer_count: 4,
    commit_intent_distribution: {
      feature:      312,
      bugfix:       189,
      refactor:     94,
      test:         112,
      docs:         47,
      chore:        63,
      unclassified: 30,
    },
  };
}

export function mockTodayPulse(): TodayPulseResponse {
  return {
    date:    date(0),
    insights: [
      { id: uuid('i1'), type: 'activity',    severity: 'info',     body: '5 developers pushed commits today across 3 repositories.',          confidence: 'high' },
      { id: uuid('i2'), type: 'bus_factor',  severity: 'warning',  body: 'Bus factor dropped to 2 on the Payments API repository.',           confidence: 'medium' },
      { id: uuid('i3'), type: 'pr_cycle',    severity: 'info',     body: 'Average PR review time improved by 18% compared to last week.',     confidence: 'high' },
      { id: uuid('i4'), type: 'collaboration', severity: 'info',   body: 'Cross-team collaboration density is above the 30-day average.',     confidence: 'medium' },
    ],
    narrative:            'The team had a solid engineering day — commit volume is on trend, review cycles improved, though the Payments API bus factor warrants attention.',
    narrative_confidence: 'ai',
    generated_at:         iso(0),
  };
}

export function mockWorkspaceFlags(): WorkspaceFlagsResponse {
  return {
    workspaceId: 'mock-workspace-id-0001',
    flags: {
      leaderboardEnabled:   true,
      developerCardEnabled: true,
      pseudonymiseNames:    false,
      updatedAt:            iso(10),
    },
  };
}
