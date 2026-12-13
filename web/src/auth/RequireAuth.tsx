import { Suspense } from 'react';
import { Navigate, Outlet, useLocation } from 'react-router-dom';
import { useAuthStore } from './auth-store';
import { Splash } from '@/components/Splash';

/** Guards routes that require an authenticated session. */
export function RequireAuth() {
  const status = useAuthStore((s) => s.status);
  const location = useLocation();
  if (status !== 'authenticated') {
    return <Navigate to="/login" replace state={{ from: location.pathname }} />;
  }
  return <Outlet />;
}

/** Public-only routes (login/register/accept). Redirects authed users away. */
export function PublicOnly() {
  const status = useAuthStore((s) => s.status);
  if (status === 'authenticated') return <Navigate to="/workspaces" replace />;
  return (
    <Suspense fallback={<Splash />}>
      <Outlet />
    </Suspense>
  );
}
