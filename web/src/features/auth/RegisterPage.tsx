import { useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { AuthShell } from './AuthShell';
import { Button } from '@/components/ui/Button';
import { Field, Input, Checkbox } from '@/components/ui/Field';
import { Icon } from '@/components/ui/Icon';
import { ApiRequestError } from '@/lib/api-client';
import { authApi } from '@/auth/auth-api';
import { useAuthStore } from '@/auth/auth-store';
import { usePasswordPolicy, passwordChecks } from '@/auth/usePasswordPolicy';
import { toast } from '@/lib/toast';
import { cn } from '@/lib/cn';

export function RegisterPage() {
  const navigate = useNavigate();
  const setUser = useAuthStore((s) => s.setUser);
  const policy = usePasswordPolicy();

  const [email, setEmail] = useState('');
  const [fullName, setFullName] = useState('');
  const [password, setPassword] = useState('');
  const [roleLabel, setRoleLabel] = useState('');
  const [remember, setRemember] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const checks = useMemo(() => passwordChecks(password, policy), [password, policy]);
  const allValid = checks.every((c) => c.ok);

  const onSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!allValid) {
      setError('Please meet all the password requirements.');
      return;
    }
    setLoading(true);
    try {
      const { user } = await authApi.register({
        email,
        full_name: fullName,
        password,
        role_label: roleLabel.trim() || undefined,
        remember_me: remember,
      });
      setUser(user);
      toast.success('Account created');
      navigate('/workspaces', { replace: true });
    } catch (err) {
      setError(
        err instanceof ApiRequestError
          ? err.code === 'EMAIL_ALREADY_REGISTERED'
            ? 'An account with this email already exists.'
            : err.message
          : 'Could not create your account. Please try again.',
      );
    } finally {
      setLoading(false);
    }
  };

  return (
    <AuthShell
      title="Create your DevPulse account"
      subtitle="You'll start a free workspace and become its admin."
      footer={
        <>
          Already have an account?{' '}
          <Link to="/login" className="link">
            Sign in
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
          <Input id="email" type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@company.com" />
        </Field>
        <Field label="Full name" htmlFor="name" required>
          <Input id="name" autoComplete="name" required value={fullName} onChange={(e) => setFullName(e.target.value)} placeholder="Alice Nguyen" />
        </Field>
        <Field label="Password" htmlFor="password" required hint="Set a strong password you'll remember.">
          <Input id="password" type="password" autoComplete="new-password" required value={password} onChange={(e) => setPassword(e.target.value)} placeholder="••••••••" />
        </Field>
        <ul className="grid grid-cols-2 gap-x-3 gap-y-1.5">
          {checks.map((c) => (
            <li key={c.label} className={cn('flex items-center gap-1.5 text-xs', c.ok ? 'text-success-fg' : 'text-muted-2')}>
              <Icon name={c.ok ? 'check' : 'dot'} size={c.ok ? 13 : 8} strokeWidth={c.ok ? 3 : 0} />
              {c.label}
            </li>
          ))}
        </ul>
        <Field label="Role label (optional)" htmlFor="role" hint="Free-text job title shown in reports.">
          <Input id="role" value={roleLabel} onChange={(e) => setRoleLabel(e.target.value)} placeholder="Engineering Manager" />
        </Field>
        <Checkbox checked={remember} onChange={setRemember} label="Keep me signed in for 30 days" />
        <Button type="submit" loading={loading} className="w-full" size="lg" disabled={!allValid && password.length > 0}>
          Create account
        </Button>
      </form>
    </AuthShell>
  );
}
