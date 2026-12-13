import { lazy, useEffect } from 'react';
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';
import { useAuthStore } from './auth/auth-store';
import { RequireAuth, PublicOnly } from './auth/RequireAuth';
import { WorkspaceProvider } from './auth/WorkspaceContext';
import { AppShell } from './components/layout/AppShell';
import { Splash } from './components/Splash';

// Route-level code splitting: each page loads on demand.
const LoginPage = lazy(() => import('./features/auth/LoginPage').then((m) => ({ default: m.LoginPage })));
const RegisterPage = lazy(() => import('./features/auth/RegisterPage').then((m) => ({ default: m.RegisterPage })));
const AcceptInvitationPage = lazy(() =>
  import('./features/auth/AcceptInvitationPage').then((m) => ({ default: m.AcceptInvitationPage })),
);

const WorkspaceListPage = lazy(() =>
  import('./features/workspaces/WorkspaceListPage').then((m) => ({ default: m.WorkspaceListPage })),
);
const WorkspaceCreatePage = lazy(() =>
  import('./features/workspaces/WorkspaceCreatePage').then((m) => ({ default: m.WorkspaceCreatePage })),
);
const WorkspaceSettingsPage = lazy(() =>
  import('./features/workspaces/WorkspaceSettingsPage').then((m) => ({ default: m.WorkspaceSettingsPage })),
);
const WorkspaceFlagsPage = lazy(() =>
  import('./features/workspaces/WorkspaceFlagsPage').then((m) => ({ default: m.WorkspaceFlagsPage })),
);

const ProfilePage = lazy(() => import('./features/account/ProfilePage').then((m) => ({ default: m.ProfilePage })));
const PasswordPage = lazy(() => import('./features/account/PasswordPage').then((m) => ({ default: m.PasswordPage })));
const SessionsPage = lazy(() => import('./features/account/SessionsPage').then((m) => ({ default: m.SessionsPage })));

const TeamDashboardPage = lazy(() =>
  import('./features/dashboard/TeamDashboardPage').then((m) => ({ default: m.TeamDashboardPage })),
);
const ProjectsPage = lazy(() => import('./features/projects/ProjectsPage').then((m) => ({ default: m.ProjectsPage })));
const ProjectDetailPage = lazy(() =>
  import('./features/projects/ProjectDetailPage').then((m) => ({ default: m.ProjectDetailPage })),
);
const MembersPage = lazy(() => import('./features/members/MembersPage').then((m) => ({ default: m.MembersPage })));
const InvitationsPage = lazy(() =>
  import('./features/invitations/InvitationsPage').then((m) => ({ default: m.InvitationsPage })),
);
const ConsentOverviewPage = lazy(() =>
  import('./features/consent/ConsentOverviewPage').then((m) => ({ default: m.ConsentOverviewPage })),
);
const MyPrivacyPage = lazy(() => import('./features/consent/MyPrivacyPage').then((m) => ({ default: m.MyPrivacyPage })));

export function AppRouter() {
  const status = useAuthStore((s) => s.status);
  const bootstrap = useAuthStore((s) => s.bootstrap);

  useEffect(() => {
    if (status === 'idle') void bootstrap();
  }, [status, bootstrap]);

  if (status === 'idle' || status === 'loading') {
    return <Splash />;
  }

  return (
    <BrowserRouter>
      <Routes>
        <Route element={<PublicOnly />}>
          <Route path="/login" element={<LoginPage />} />
          <Route path="/register" element={<RegisterPage />} />
          <Route path="/accept" element={<AcceptInvitationPage />} />
        </Route>

        <Route element={<RequireAuth />}>
          {/* General (no workspace context) */}
          <Route element={<AppShell />}>
            <Route index element={<Navigate to="/workspaces" replace />} />
            <Route path="/workspaces" element={<WorkspaceListPage />} />
            <Route path="/workspaces/new" element={<WorkspaceCreatePage />} />
            <Route path="/account/profile" element={<ProfilePage />} />
            <Route path="/account/password" element={<PasswordPage />} />
            <Route path="/account/sessions" element={<SessionsPage />} />
          </Route>

          {/* Workspace-scoped */}
          <Route
            path="/w/:workspaceId"
            element={
              <WorkspaceProvider>
                <AppShell />
              </WorkspaceProvider>
            }
          >
            <Route index element={<Navigate to="dashboard" replace />} />
            <Route path="dashboard" element={<TeamDashboardPage />} />
            <Route path="projects" element={<ProjectsPage />} />
            <Route path="projects/:projectId" element={<ProjectDetailPage />} />
            <Route path="members" element={<MembersPage />} />
            <Route path="invitations" element={<InvitationsPage />} />
            <Route path="consent" element={<ConsentOverviewPage />} />
            <Route path="privacy" element={<MyPrivacyPage />} />
            <Route path="settings" element={<WorkspaceSettingsPage />} />
            <Route path="flags" element={<WorkspaceFlagsPage />} />
          </Route>
        </Route>

        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </BrowserRouter>
  );
}
