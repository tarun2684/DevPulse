import { createContext, useContext, type ReactNode } from 'react';
import { Navigate, useParams } from 'react-router-dom';
import { useMembershipFor } from './auth-store';

/**
 * Workspace-scoped context. The current user's role + workspace metadata are
 * derived from /auth/me memberships (always available once authenticated), so
 * role-gated navigation renders without an extra fetch. As a layout route,
 * WorkspaceProvider wraps AppShell and renders its children so the sidebar and
 * every workspace page can read the active workspace.
 */

interface WorkspaceContextValue {
  workspaceId: string;
  membershipId: string;
  role: 'admin' | 'manager' | 'developer';
  name: string;
  slug: string;
  logoUrl: string | null;
  timezone: string;
}

const Ctx = createContext<WorkspaceContextValue | null>(null);

export function WorkspaceProvider({ children }: { children: ReactNode }) {
  const { workspaceId } = useParams<{ workspaceId: string }>();
  const membership = useMembershipFor(workspaceId);

  if (!workspaceId || !membership) {
    // Not an active member of this workspace — bounce to the list.
    return <Navigate to="/workspaces" replace />;
  }

  const value: WorkspaceContextValue = {
    workspaceId,
    membershipId: membership.membership_id,
    role: membership.role,
    name: membership.workspace_name,
    slug: membership.workspace_slug,
    logoUrl: membership.workspace_logo_url,
    timezone: membership.workspace_timezone,
  };

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

/** Throws when called outside a WorkspaceProvider. Use in workspace-scoped pages. */
export function useWorkspace(): WorkspaceContextValue {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error('useWorkspace must be used within a WorkspaceProvider');
  return ctx;
}

/** Returns null when called outside a WorkspaceProvider. Safe to use in Sidebar. */
export function useOptionalWorkspace(): WorkspaceContextValue | null {
  return useContext(Ctx);
}
