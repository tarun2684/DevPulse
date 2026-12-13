import { useState } from 'react';
import { Link, useNavigate, useLocation } from 'react-router-dom';
import { AuthShell } from './AuthShell';
import { Button } from '@/components/ui/Button';
import { Field, Input, Checkbox } from '@/components/ui/Field';
import { ApiRequestError } from '@/lib/api-client';
import { authApi } from '@/auth/auth-api';
import { useAuthStore } from '@/auth/auth-store';
import { toast } from '@/lib/toast';

export function LoginPage() {
  const navigate = useNavigate();
  const location = useLocation();
  const setUser = useAuthStore((s) => s.setUser);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [remember, setRemember] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const redirect = (location.state as { from?: string } | null)?.from ?? '/workspaces';

  const onSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      const { user } = await authApi.login({ email, password, remember_me: remember });
      setUser(user);
      toast.success('Welcome back');
      navigate(redirect, { replace: true });
    } catch (err) {
      setError(
        err instanceof ApiRequestError && err.code === 'INVALID_CREDENTIALS'
          ? 'Invalid email or password.'
          : err instanceof ApiRequestError
            ? err.message
            : 'Could not sign in. Please try again.',
      );
    } finally {
      setLoading(false);
    }
  };

  return (
    <AuthShell
      title="Sign in to DevPulse"
      subtitle="Engineering analytics with developer consent built in."
      footer={
        <>
          New to DevPulse?{' '}
          <Link to="/register" className="link">
            Create an account
          </Link>
        </>
      }
    >
      <form onSubmit={onSubmit} className="flex flex-col gap-4">
        {error && (
          <div className="rounded-xl border border-danger-soft bg-danger-soft px-3.5 py-2.5 text-sm text-danger-fg">
            {error}
          </div>
        )}
        <Field label="Email" htmlFor="email" required>
          <Input
            id="email"
            type="email"
            autoComplete="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="you@company.com"
          />
        </Field>
        <Field label="Password" htmlFor="password" required>
          <Input
            id="password"
            type="password"
            autoComplete="current-password"
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="••••••••"
          />
        </Field>
        <div className="flex items-center justify-between">
          <Checkbox checked={remember} onChange={setRemember} label="Remember me" />
        </div>
        <Button type="submit" loading={loading} className="w-full" size="lg">
          Sign in
        </Button>
      </form>

      <div className="mt-5 flex items-center gap-3">
        <div className="h-px flex-1 bg-border" />
        <span className="text-xs text-muted-2">or</span>
        <div className="h-px flex-1 bg-border" />
      </div>
      <Button variant="secondary" className="mt-4 w-full" disabled title="Google SSO is not yet available">
        <span className="mr-1">Continue with Google</span>
        <span className="text-xxs text-muted-2">(coming soon)</span>
      </Button>
    </AuthShell>
  );
}
