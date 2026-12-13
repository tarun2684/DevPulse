/**
 * Demo mode fetch interceptor.
 * Installed once at app boot when DEMO_MODE is true.
 * Matches API request paths and returns mock JSON without hitting the network.
 */

import {
  MOCK_WORKSPACES,
  mockWorkspaceSettings,
  mockWorkspaceFlags,
  mockMemberList,
  mockMemberDetail,
  mockInvitations,
  mockProjectList,
  mockProjectDetail,
  mockProjectMembers,
  mockProjectRepos,
  mockConsentStates,
  mockMyConsent,
  mockConsentAudit,
  mockLeave,
  mockTeamKpis,
  mockTodayPulse,
  createMockWorkspace,
  MOCK_USER_PROFILE,
  MOCK_MEMBERS,
} from './mock-api';
import { matchesDemoRoute } from './demo-route-matching';

type MockFn = (url: string, body?: unknown) => unknown;

// ── Route table ──────────────────────────────────────────────────────────────
// Entries are tested in order; first match wins.
// String patterns match exact paths; regular expressions match path shapes.

interface Route {
  method: string;
  pattern: RegExp | string;
  handler: MockFn;
  status?: number;
}

const ROUTES: Route[] = [
  // ── Auth ──────────────────────────────────────────────────────────────────
  { method: 'GET',   pattern: '/api/v1/auth/me',
    handler: () => MOCK_USER_PROFILE,
  },
  { method: 'POST',  pattern: '/api/v1/auth/logout',    handler: () => null, status: 204 },
  { method: 'PATCH', pattern: '/api/v1/users/me',
    handler: (_url, body) => {
      const updates = body as {
        full_name?: string;
        role_label?: string | null;
        notification_prefs?: Record<string, unknown>;
      };
      const profile = {
        ...MOCK_USER_PROFILE,
        ...updates,
        notification_prefs: {
          ...MOCK_USER_PROFILE.notification_prefs,
          ...updates.notification_prefs,
        },
        updated_at: new Date().toISOString(),
      };
      Object.assign(MOCK_USER_PROFILE, profile);
      return MOCK_USER_PROFILE;
    },
  },
  { method: 'PATCH', pattern: '/api/v1/users/me/password', handler: () => null, status: 204 },
  { method: 'GET',   pattern: '/api/v1/auth/password-policy',
    handler: () => ({ minLength: 8, maxLength: 128, requiresUppercase: true, requiresDigit: true, requiresSpecialChar: true, disallowLastN: 5, resetLinkExpiryMinutes: 60, magicLinkExpiryMinutes: 15 }),
  },

  // ── Workspaces ────────────────────────────────────────────────────────────
  { method: 'GET',   pattern: '/api/v1/workspaces',
    handler: () => ({ items: MOCK_WORKSPACES }),
  },
  { method: 'POST',  pattern: '/api/v1/workspaces',
    handler: (_url, body) => createMockWorkspace(body as { name: string; timezone: string; industry_tag?: string }),
    status: 201,
  },
  { method: 'GET',   pattern: /^\/api\/v1\/workspaces\/([^/]+)$/,
    handler: (url) => {
      const id = url.split('/').pop()!.split('?')[0];
      return mockWorkspaceSettings(id);
    },
  },
  { method: 'PATCH', pattern: /^\/api\/v1\/workspaces\/([^/]+)$/,
    handler: (url, body) => {
      const id = url.split('/').pop()!.split('?')[0];
      return { ...mockWorkspaceSettings(id), ...(body as object) };
    },
  },
  { method: 'PATCH', pattern: /^\/api\/v1\/workspaces\/([^/]+)\/flags$/,
    handler: () => mockWorkspaceFlags(),
  },

  // ── Dashboard ─────────────────────────────────────────────────────────────
  { method: 'GET',   pattern: /dashboard\/team\/today-pulse/,
    handler: () => mockTodayPulse(),
  },
  { method: 'GET',   pattern: /dashboard\/team/,
    handler: (url) => {
      let from = '2024-01-01';
      let to   = '2024-01-30';
      try {
        // url may be a relative path; prepend a base so URL() can parse it
        const base = url.startsWith('http') ? url : `http://localhost${url}`;
        const p = new URL(base).searchParams;
        from = p.get('from') ?? from;
        to   = p.get('to')   ?? to;
      } catch { /* use defaults */ }
      return mockTeamKpis(from, to);
    },
  },

  // ── Projects ──────────────────────────────────────────────────────────────
  { method: 'GET',   pattern: /\/projects\/([^/]+)\/members$/,
    handler: (url) => {
      const id = url.match(/\/projects\/([^/]+)\/members/)![1];
      return mockProjectMembers(id);
    },
  },
  { method: 'GET',   pattern: /\/projects\/([^/]+)\/repositories$/,
    handler: (url) => {
      const id = url.match(/\/projects\/([^/]+)\/repositories/)![1];
      return mockProjectRepos(id);
    },
  },
  { method: 'GET',   pattern: /\/projects\/([^/]+)$/,
    handler: (url) => {
      const id = url.match(/\/projects\/([^/]+)/)![1].split('?')[0];
      return mockProjectDetail(id);
    },
  },
  { method: 'GET',   pattern: /\/projects$/,
    handler: () => mockProjectList(),
  },
  { method: 'POST',  pattern: /\/projects$/,
    handler: (_url, body) => {
      const b = body as { name: string; description?: string };
      return { id: 'new-project-id', workspace_id: 'mock-workspace-id-0001', name: b.name, description: b.description ?? null, status: 'active', delete_at: null, archived_at: null, member_count: 0, repo_count: 0, created_at: new Date().toISOString(), updated_at: new Date().toISOString() };
    },
    status: 201,
  },
  { method: 'PATCH', pattern: /\/projects\/([^/]+)$/,
    handler: (url, body) => {
      const id = url.match(/\/projects\/([^/]+)/)![1].split('?')[0];
      return { ...mockProjectDetail(id), ...(body as object) };
    },
  },
  { method: 'POST',  pattern: /\/projects\/([^/]+)\/(archive|restore)$/,
    handler: (url) => {
      const id = url.match(/\/projects\/([^/]+)/)![1];
      const action = url.includes('archive') ? 'archived' : 'active';
      return { ...mockProjectDetail(id), status: action };
    },
  },
  { method: 'POST',  pattern: /\/projects\/([^/]+)\/members$/,   handler: () => ({ project_id: 'x', membership_id: 'x', user_id: 'x', role: 'developer', membership_status: 'active', full_name: 'New Member', email: null, added_by: 'x', added_at: new Date().toISOString() }), status: 201 },
  { method: 'DELETE',pattern: /\/projects\/([^/]+)\/members\//, handler: () => null, status: 204 },
  { method: 'POST',  pattern: /\/projects\/([^/]+)\/repositories$/,
    handler: () => ({ project_id: 'x', repository_id: 'x', platform: 'github', repository_name: 'acme/new-repo', repository_description: null, html_url: null, is_archived: false, monitored: false, repository_health: 'healthy', added_by: 'x', added_at: new Date().toISOString() }),
    status: 201,
  },
  { method: 'DELETE',pattern: /\/projects\/([^/]+)\/repositories\//, handler: () => null, status: 204 },

  // ── Members ───────────────────────────────────────────────────────────────
  { method: 'GET',   pattern: /\/consent-states$/,
    handler: () => mockConsentStates(),
  },
  { method: 'GET',   pattern: /\/memberships\/([^/]+)\/consent-audit$/,
    handler: (url) => {
      const id = url.match(/\/memberships\/([^/]+)\/consent-audit/)![1];
      return mockConsentAudit(id);
    },
  },
  { method: 'GET',   pattern: /\/memberships\/([^/]+)\/consent$/,
    handler: (url) => {
      const id = url.match(/\/memberships\/([^/]+)\/consent/)![1];
      return mockMyConsent(id);
    },
  },
  { method: 'PATCH', pattern: /\/memberships\/([^/]+)\/consent$/,
    handler: (url, body) => {
      const id = url.match(/\/memberships\/([^/]+)\/consent/)![1];
      const b = body as { action: string; metrics_consent?: boolean; ai_narrative_consent?: boolean };
      const current = mockMyConsent(id);
      if (b.action === 'pause') return { ...current, state: 'paused', paused_at: new Date().toISOString() };
      if (b.action === 'resume') return { ...current, state: 'individual_consent', paused_at: null, metrics_consent: b.metrics_consent ?? current.metrics_consent, ai_narrative_consent: b.ai_narrative_consent ?? current.ai_narrative_consent };
      return { ...current, metrics_consent: b.metrics_consent ?? current.metrics_consent, ai_narrative_consent: b.ai_narrative_consent ?? current.ai_narrative_consent, state: (b.metrics_consent || b.ai_narrative_consent) ? 'individual_consent' : 'accepted_no_consent' };
    },
  },
  { method: 'POST',  pattern: /\/resend-consent-invitation$/,
    handler: (url) => {
      const id = url.match(/\/memberships\/([^/]+)\/resend/)![1];
      return { membership_id: id, email: 'member@acme.com', expires_at: new Date(Date.now() + 72*3600*1000).toISOString(), resent_count: 1, resent_at: new Date().toISOString() };
    },
  },
  { method: 'GET',   pattern: /\/members$/,
    handler: () => mockMemberList(),
  },
  { method: 'GET',   pattern: /\/memberships\/([^/]+)\/leave$/,
    handler: () => mockLeave(),
  },
  { method: 'POST',  pattern: /\/memberships\/([^/]+)\/leave$/,
    handler: (_url, body) => {
      const b = body as { startDate: string; endDate: string; reason?: string };
      return { id: 'new-leave-id', membership_id: 'x', workspace_id: 'x', start_date: b.startDate, end_date: b.endDate, reason: b.reason ?? null, logged_by: 'x', created_at: new Date().toISOString() };
    },
    status: 201,
  },
  { method: 'DELETE',pattern: /\/leave\//, handler: () => null, status: 204 },
  { method: 'GET',   pattern: /\/memberships\/([^/]+)\/git-identities$/,
    handler: () => ({ items: MOCK_MEMBERS[0].platform_usernames }),
  },
  { method: 'POST',  pattern: /\/memberships\/([^/]+)\/git-identities$/,
    handler: (_url, body) => {
      const b = body as { platform: string; handle: string };
      return { id: 'new-git-id', workspace_id: 'x', membership_id: 'x', platform: b.platform, handle: b.handle, external_user_id: null, created_at: new Date().toISOString() };
    },
    status: 201,
  },
  { method: 'DELETE',pattern: /\/git-identities\//, handler: () => null, status: 204 },
  { method: 'GET',   pattern: /\/memberships\/([^/]+)$/,
    handler: (url) => {
      const id = url.match(/\/memberships\/([^/]+)/)![1].split('?')[0];
      return mockMemberDetail(id);
    },
  },
  { method: 'PATCH', pattern: /\/memberships\/([^/]+)$/,
    handler: (url, body) => {
      const id = url.match(/\/memberships\/([^/]+)/)![1].split('?')[0];
      const m = mockMemberDetail(id);
      return { membership_id: m.membership_id, workspace_id: m.workspace_id, user_id: m.user_id, role: (body as { role?: string }).role ?? m.role, status: m.status, admin_notes: (body as { adminNotes?: string | null }).adminNotes ?? m.admin_notes, updated_at: new Date().toISOString() };
    },
  },
  { method: 'DELETE',pattern: /\/memberships\/([^/]+)$/,
    handler: (url) => {
      const id = url.match(/\/memberships\/([^/]+)/)![1].split('?')[0];
      const m = mockMemberDetail(id);
      return { membership_id: m.membership_id, workspace_id: m.workspace_id, user_id: m.user_id, role: m.role, status: 'removed', removed_at: new Date().toISOString() };
    },
  },
  { method: 'POST',  pattern: /\/memberships\/([^/]+)\/reinvite$/,
    handler: (url) => {
      const id = url.match(/\/memberships\/([^/]+)\/reinvite/)![1];
      const m = mockMemberDetail(id);
      return { membership_id: m.membership_id, email: m.email, role: m.role, expires_at: new Date(Date.now() + 72*3600*1000).toISOString(), resent_count: 1 };
    },
  },
  { method: 'POST',  pattern: /\/transfer-admin$/,
    handler: (_url, body) => {
      const b = body as { toMembershipId: string; newRole: string };
      return { new_admin_membership_id: b.toMembershipId, former_admin_membership_id: 'mock-membership-id-0001', new_admin_role: 'admin', former_admin_role: b.newRole };
    },
  },

  // ── Invitations ───────────────────────────────────────────────────────────
  { method: 'GET',   pattern: /\/invitations$/,
    handler: () => mockInvitations(),
  },
  { method: 'POST',  pattern: /\/invitations$/,
    handler: (_url, body) => {
      const rows = Array.isArray(body) ? body : [body];
      return { results: rows.map((r: { email: string; role: string }) => ({ ok: true, email: r.email, data: { id: 'new-inv-id', workspace_id: 'x', email: r.email, role: r.role, status: 'pending', expires_at: new Date(Date.now()+72*3600*1000).toISOString(), resent_count: 0, resent_at: null, accepted_at: null, revoked_at: null, created_at: new Date().toISOString() } })) };
    },
    status: 201,
  },
  { method: 'DELETE',pattern: /\/invitations\/([^/]+)$/,         handler: () => null, status: 204 },
  { method: 'POST',  pattern: /\/invitations\/([^/]+)\/resend$/,  handler: () => null, status: 204 },

  // ── Health ────────────────────────────────────────────────────────────────
  { method: 'GET',   pattern: '/health', handler: () => ({ status: 'ok' }) },
  { method: 'GET',   pattern: '/ready',  handler: () => ({ status: 'ready', checks: { database: 'up', redis: 'up', worker: 'up' } }) },
];

// ── Interceptor ──────────────────────────────────────────────────────────────

function delay(ms = 180): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

let installed = false;

export function installDemoInterceptor(): void {
  if (installed || typeof window === 'undefined') return;
  installed = true;

  const realFetch = window.fetch.bind(window);

  window.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = typeof input === 'string' ? input : input instanceof Request ? input.url : input.toString();
    const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase();

    // Only intercept API paths
    if (!url.includes('/api/v1') && !url.startsWith('/health') && !url.startsWith('/ready')) {
      return realFetch(input, init);
    }

    const route = ROUTES.find((r) => r.method === method && matchesDemoRoute(r.pattern, url));

    if (!route) {
      // Unmapped route — return a 404 so the UI shows its error state clearly
      await delay(80);
      return new Response(JSON.stringify({ error: { code: 'NOT_FOUND', message: `Demo: no mock for ${method} ${url}`, correlationId: 'demo' } }), { status: 404, headers: { 'content-type': 'application/json' } });
    }

    await delay(150 + Math.random() * 100); // realistic latency

    let body: unknown;
    try {
      body = init?.body ? JSON.parse(init.body as string) : undefined;
    } catch {
      body = undefined;
    }

    const result = route.handler(url, body);
    const status = route.status ?? 200;

    if (status === 204 || result === null) {
      return new Response(null, { status: 204, headers: { 'content-type': 'application/json' } });
    }

    return new Response(JSON.stringify(result), {
      status,
      headers: { 'content-type': 'application/json' },
    });
  };
}
