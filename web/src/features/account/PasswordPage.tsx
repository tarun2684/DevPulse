import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useMutation } from '@tanstack/react-query';
import { authApi } from '@/auth/auth-api';
import { useAuthStore } from '@/auth/auth-store';
import { usePasswordPolicy, passwordChecks } from '@/auth/usePasswordPolicy';
import { PageHeader } from '@/components/shared/PageHeader';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Field, Input } from '@/components/ui/Field';
import { Icon } from '@/components/ui/Icon';
import { toast } from '@/lib/toast';
import { cn } from '@/lib/cn';
import { ApiRequestError } from '@/lib/api-client';

export function PasswordPage() {
  const navigate = useNavigate();
  const user = useAuthStore((s) => s.user);
  const clear = useAuthStore((s) => s.clear);
  const policy = usePasswordPolicy();
  const hasPassword = !!user?.has_password;

  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [showCurrent, setShowCurrent] = useState(false);
  const [showNext, setShowNext] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const checks = useMemo(() => passwordChecks(next, policy), [next, policy]);
  const nextValid = checks.every((c) => c.ok);

  const change = useMutation({
    mutationFn: () => authApi.changePassword({ current_password: hasPassword ? current : undefined, new_password: next }),
    onSuccess: async () => {
      toast.success('Password changed. Please sign in again.');
      clear();
      navigate('/login', { replace: true });
    },
    onError: (err) => {
      if (err instanceof ApiRequestError) {
        if (err.code === 'INVALID_CREDENTIALS') setError('Your current password is incorrect.');
        else if (err.code === 'CURRENT_PASSWORD_REQUIRED') setError('Enter your current password.');
        else if (err.code === 'PASSWORD_REUSE_DENIED') setError("You can't reuse one of your last 5 passwords.");
        else if (err.code === 'PASSWORD_POLICY_VIOLATION') setError('The new password does not meet the policy.');
        else setError(err.message);
      } else setError('Could not change your password.');
    },
  });

  const onSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!nextValid) {
      setError('The new password does not meet the requirements.');
      return;
    }
    if (hasPassword && !current) {
      setError('Enter your current password.');
      return;
    }
    change.mutate();
  };

  return (
    <div className="mx-auto max-w-xl">
      <PageHeader
        title="Password"
        description={hasPassword ? 'Change your password. All other sessions will be signed out.' : 'Set a password for your SSO-only account.'}
      />
      <Card>
        <form onSubmit={onSubmit} className="flex flex-col gap-4 p-5">
          {error && (
            <div className="rounded-xl border border-danger-soft bg-danger-soft px-3.5 py-2.5 text-sm text-danger-fg">
              {error}
            </div>
          )}
          {hasPassword && (
            <Field label="Current password" htmlFor="current" required>
              <div className="relative">
                <Input id="current" type={showCurrent ? 'text' : 'password'} value={current} onChange={(e) => setCurrent(e.target.value)} autoComplete="current-password" className="pr-10" />
                <button type="button" className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-2 hover:text-text" onClick={() => setShowCurrent((v) => !v)} aria-label="Toggle visibility">
                  <Icon name={showCurrent ? 'eye-off' : 'eye'} size={16} />
                </button>
              </div>
            </Field>
          )}
          <Field label="New password" htmlFor="next" required>
            <div className="relative">
              <Input id="next" type={showNext ? 'text' : 'password'} value={next} onChange={(e) => setNext(e.target.value)} autoComplete="new-password" className="pr-10" invalid={next.length > 0 && !nextValid} />
              <button type="button" className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-2 hover:text-text" onClick={() => setShowNext((v) => !v)} aria-label="Toggle visibility">
                <Icon name={showNext ? 'eye-off' : 'eye'} size={16} />
              </button>
            </div>
          </Field>
          <ul className="grid grid-cols-2 gap-x-3 gap-y-1.5">
            {checks.map((c) => (
              <li key={c.label} className={cn('flex items-center gap-1.5 text-xs', c.ok ? 'text-success-fg' : 'text-muted-2')}>
                <Icon name={c.ok ? 'check' : 'dot'} size={c.ok ? 13 : 8} strokeWidth={c.ok ? 3 : 0} />
                {c.label}
              </li>
            ))}
          </ul>
          <div className="flex items-center justify-end pt-1">
            <Button type="submit" loading={change.isPending} disabled={!nextValid}>
              {hasPassword ? 'Change password' : 'Set password'}
            </Button>
          </div>
        </form>
      </Card>
    </div>
  );
}
