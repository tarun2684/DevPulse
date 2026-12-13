import { useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { AuthShell } from './AuthShell';
import { Button } from '@/components/ui/Button';
import { Field, Input, Checkbox } from '@/components/ui/Field';
import { Icon } from '@/components/ui/Icon';
import { ApiRequestError } from '@/lib/api-client';
import { invitationsApi } from '@/features/invitations/invitations-api';
import { useAuthStore } from '@/auth/auth-store';
import { usePasswordPolicy, passwordChecks } from '@/auth/usePasswordPolicy';
import { toast } from '@/lib/toast';
import { cn } from '@/lib/cn';

export function AcceptInvitationPage() {
  const [params] = useSearchParams();
  const token = params.get('token') ?? '';
  const navigate = useNavigate();
  const refresh = useAuthStore((s) => s.refresh);
  const policy = usePasswordPolicy();

  const [metricsConsent, setMetricsConsent] = useState(true);
  const [aiConsent, setAiConsent] = useState(false);
  const [fullName, setFullName] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const checks = password ? passwordChecks(password, policy) : [];
  const passwordValid = password.length === 0 || checks.every((c) => c.ok);

  const onSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (password && !passwordValid) {
      setError('Your password does not meet the requirements.');
      return;
    }
    setLoading(true);
    try {
      const res = await invitationsApi.accept({
        token,
        metrics_consent: metricsConsent,
        ai_narrative_consent: aiConsent,
        full_name: fullName.trim() || undefined,
        password: password || undefined,
      });
      await refresh();
      toast.success('Invitation accepted');
      navigate(`/w/${res.workspace_id}/dashboard`, { replace: true });
    } catch (err) {
      setError(
        err instanceof ApiRequestError
          ? err.message
          : 'Could not accept this invitation. The link may be invalid or expired.',
      );
    } finally {
      setLoading(false);
    }
  };

  if (!token) {
    return (
      <AuthShell title="Accept your invitation">
        <div className="text-center">
          <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-2xl bg-danger-soft text-danger">
            <Icon name="alert" size={24} />
          </div>
          <p className="text-sm text-muted">
            This invitation link is missing a token. Use the link from your invitation email.
          </p>
          <Link to="/login" className="link mt-4 inline-block">
            Back to sign in
          </Link>
        </div>
      </AuthShell>
    );
  }

  return (
    <AuthShell
      title="Accept your invitation"
      subtitle="Join the workspace and choose what you share."
      footer={
        <>
          Already a member?{' '}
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

        <div className="rounded-xl border border-border bg-surface-2 p-4">
          <p className="text-sm font-medium text-text">Your consent choices</p>
          <p className="mt-1 text-xs text-muted-2">
            You can change these any time from “My privacy”. Consent is always yours to control.
          </p>
          <div className="mt-3 flex flex-col gap-2.5">
            <Checkbox checked={metricsConsent} onChange={setMetricsConsent} label="Share metric drill-downs with my managers" />
            <Checkbox checked={aiConsent} onChange={setAiConsent} label="Share AI-generated weekly narratives with my managers" />
          </div>
        </div>

        <div className="rounded-xl border border-border bg-surface-2 p-4">
          <p className="text-sm font-medium text-text">Account details</p>
          <p className="mt-1 text-xs text-muted-2">
            Fill these in only if you don't already have a DevPulse account for this email.
          </p>
          <div className="mt-3 flex flex-col gap-4">
            <Field label="Full name" htmlFor="name">
              <Input id="name" value={fullName} onChange={(e) => setFullName(e.target.value)} placeholder="Alice Nguyen" />
            </Field>
            <Field label="Password" htmlFor="password" hint={undefined}>
              <Input id="password" type="password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder="••••••••" autoComplete="new-password" />
            </Field>
            {password.length > 0 && (
              <ul className="grid grid-cols-2 gap-x-3 gap-y-1.5">
                {checks.map((c) => (
                  <li key={c.label} className={cn('flex items-center gap-1.5 text-xs', c.ok ? 'text-success-fg' : 'text-muted-2')}>
                    <Icon name={c.ok ? 'check' : 'dot'} size={c.ok ? 13 : 8} strokeWidth={c.ok ? 3 : 0} />
                    {c.label}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>

        <Button type="submit" loading={loading} className="w-full" size="lg">
          Accept & join
        </Button>
      </form>
    </AuthShell>
  );
}
