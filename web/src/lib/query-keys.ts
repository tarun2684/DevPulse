/** Centralised TanStack Query keys for cache namespacing + targeted invalidation. */

export const qk = {
  me: ['auth', 'me'] as const,
  passwordPolicy: ['auth', 'password-policy'] as const,
  sessions: ['auth', 'sessions'] as const,

  workspaces: ['workspaces'] as const,
  workspace: (id: string) => ['workspaces', id] as const,
  workspaceSettings: (id: string) => ['workspaces', id, 'settings'] as const,

  projects: (ws: string, filters?: Record<string, unknown>) =>
    ['workspaces', ws, 'projects', filters ?? {}] as const,
  project: (ws: string, id: string) => ['workspaces', ws, 'projects', id] as const,
  projectMembers: (ws: string, id: string) =>
    ['workspaces', ws, 'projects', id, 'members'] as const,
  projectRepos: (ws: string, id: string) =>
    ['workspaces', ws, 'projects', id, 'repositories'] as const,

  members: (ws: string, filters?: Record<string, unknown>) =>
    ['workspaces', ws, 'members', filters ?? {}] as const,
  member: (ws: string, id: string) => ['workspaces', ws, 'members', id] as const,
  gitIdentities: (ws: string, membershipId: string) =>
    ['workspaces', ws, 'memberships', membershipId, 'git-identities'] as const,
  leave: (ws: string, membershipId: string) =>
    ['workspaces', ws, 'memberships', membershipId, 'leave'] as const,

  invitations: (ws: string, filters?: Record<string, unknown>) =>
    ['workspaces', ws, 'invitations', filters ?? {}] as const,

  consentStates: (ws: string, filters?: Record<string, unknown>) =>
    ['workspaces', ws, 'consent-states', filters ?? {}] as const,
  myConsent: (ws: string, membershipId: string) =>
    ['workspaces', ws, 'memberships', membershipId, 'consent'] as const,
  consentAudit: (ws: string, membershipId: string) =>
    ['workspaces', ws, 'memberships', membershipId, 'consent-audit'] as const,

  teamKpis: (ws: string, from: string, to: string, project?: string | null) =>
    ['workspaces', ws, 'dashboard', 'team', from, to, project ?? null] as const,
  todayPulse: (ws: string) => ['workspaces', ws, 'dashboard', 'today-pulse'] as const,
} as const;
