import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { authApi } from '@/auth/auth-api';
import { useAuthStore } from '@/auth/auth-store';
import { qk } from '@/lib/query-keys';
import { PageHeader } from '@/components/shared/PageHeader';
import { Card, CardBody, CardHeader } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Field, Input, Select, Checkbox, Toggle } from '@/components/ui/Field';
import { Badge } from '@/components/ui/Badge';
import { toast } from '@/lib/toast';
import { formatDateTime } from '@/lib/format';
import { apiErrorMessage } from '@/components/shared/States';
import type { NotificationPrefs, UpdateProfileBody } from '@/types/api';

export function ProfilePage() {
  const user = useAuthStore((s) => s.user);
  const setUser = useAuthStore((s) => s.setUser);
  const qc = useQueryClient();

  const [fullName, setFullName] = useState('');
  const [roleLabel, setRoleLabel] = useState('');
  const [prefs, setPrefs] = useState<NotificationPrefs | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!user) return;
    setFullName(user.full_name);
    setRoleLabel(user.role_label ?? '');
    setPrefs(user.notification_prefs);
  }, [user]);

  const dirty = useMemo(() => {
    if (!user || !prefs) return false;
    const nameChanged = fullName !== user.full_name;
    const roleChanged = (roleLabel || null) !== user.role_label;
    const prefsChanged = JSON.stringify(prefs) !== JSON.stringify(user.notification_prefs);
    return nameChanged || roleChanged || prefsChanged;
  }, [fullName, roleLabel, prefs, user]);

  const update = useMutation({
    mutationFn: (body: UpdateProfileBody) => authApi.updateProfile(body),
    onSuccess: (updated) => {
      setUser(updated);
      qc.invalidateQueries({ queryKey: qk.me });
      toast.success('Profile saved');
    },
    onError: (err) => setError(apiErrorMessage(err, 'Could not save your profile.')),
  });

  const onSave = () => {
    if (!user || !prefs) return;
    setError(null);
    const body: UpdateProfileBody = {};
    if (fullName !== user.full_name) body.full_name = fullName;
    if ((roleLabel || null) !== user.role_label) body.role_label = roleLabel.trim() || null;
    if (JSON.stringify(prefs) !== JSON.stringify(user.notification_prefs)) body.notification_prefs = prefs;
    if (Object.keys(body).length === 0) return;
    update.mutate(body);
  };

  if (!user || !prefs) return null;

  const toggleChannel = (c: 'email' | 'in_app', v: boolean) =>
    setPrefs((p) => (p ? { ...p, channels: v ? [...p.channels, c] : p.channels.filter((x) => x !== c) } : p));

  return (
    <div>
      <PageHeader
        title="Profile"
        description="Manage your display name, role label, and notification preferences."
        actions={
          dirty ? (
            <>
              <Button variant="secondary" onClick={() => { setFullName(user.full_name); setRoleLabel(user.role_label ?? ''); setPrefs(user.notification_prefs); }} disabled={update.isPending}>
                Reset
              </Button>
              <Button onClick={onSave} loading={update.isPending}>Save</Button>
            </>
          ) : undefined
        }
      />
      {error && (
        <div className="mb-4 rounded-xl border border-danger-soft bg-danger-soft px-3.5 py-2.5 text-sm text-danger-fg">
          {error}
        </div>
      )}

      <div className="grid gap-5 lg:grid-cols-2">
        <Card>
          <CardHeader title="Identity" />
          <CardBody className="flex flex-col gap-4">
            <Field label="Email" hint="Email changes require a verification flow and aren't available here.">
              <Input value={user.email} disabled />
            </Field>
            <Field label="Full name" htmlFor="name">
              <Input id="name" value={fullName} onChange={(e) => setFullName(e.target.value)} />
            </Field>
            <Field label="Role label" htmlFor="role" hint="Free-text job title. Leave blank to clear.">
              <Input id="role" value={roleLabel} onChange={(e) => setRoleLabel(e.target.value)} placeholder="Senior Engineer" />
            </Field>
          </CardBody>
        </Card>

        <Card>
          <CardHeader title="Notification preferences" />
          <CardBody className="flex flex-col gap-4">
            <Field label="Delivery channels" hint="At least one channel is required.">
              <div className="flex gap-4">
                <Checkbox checked={prefs.channels.includes('email')} onChange={(v) => toggleChannel('email', v)} label="Email" />
                <Checkbox checked={prefs.channels.includes('in_app')} onChange={(v) => toggleChannel('in_app', v)} label="In-app" />
              </div>
            </Field>
            <Field label="Frequency" htmlFor="freq">
              <Select id="freq" value={prefs.frequency} onChange={(e) => setPrefs((p) => (p ? { ...p, frequency: e.target.value as NotificationPrefs['frequency'] } : p))}>
                <option value="immediate">Immediate</option>
                <option value="batched">Batched (daily digest)</option>
              </Select>
            </Field>
            <div className="flex items-center justify-between rounded-xl border border-border bg-surface-2 px-4 py-3">
              <div>
                <p className="text-sm font-medium text-text">Quiet hours</p>
                <p className="text-xs text-muted-2">Suppress non-critical notifications in this window.</p>
              </div>
              <Toggle
                checked={prefs.quiet_hours_enabled}
                onChange={(v) => setPrefs((p) => (p ? { ...p, quiet_hours_enabled: v } : p))}
              />
            </div>
            {prefs.quiet_hours_enabled && (
              <div className="grid grid-cols-2 gap-4">
                <Field label="Start" htmlFor="qs">
                  <Input id="qs" type="time" value={prefs.quiet_hours_start ?? '22:00'} onChange={(e) => setPrefs((p) => (p ? { ...p, quiet_hours_start: e.target.value } : p))} />
                </Field>
                <Field label="End" htmlFor="qe">
                  <Input id="qe" type="time" value={prefs.quiet_hours_end ?? '07:00'} onChange={(e) => setPrefs((p) => (p ? { ...p, quiet_hours_end: e.target.value } : p))} />
                </Field>
              </div>
            )}
          </CardBody>
        </Card>

        <Card className="lg:col-span-2">
          <CardHeader title="Account" />
          <CardBody className="flex flex-wrap gap-x-8 gap-y-3 text-sm">
            <Meta label="Sign-in method" value={<Badge tone={user.has_password ? 'success' : 'neutral'}>{user.has_password ? 'Password' : 'SSO only'}</Badge>} />
            <Meta label="SSO provider" value={user.sso_provider ?? <span className="text-muted-2">None</span>} />
            <Meta label="2FA" value={<Badge tone={user.totp_enabled ? 'success' : 'neutral'}>{user.totp_enabled ? 'Enabled' : 'Disabled'}</Badge>} />
            <Meta label="Created" value={formatDateTime(user.created_at)} />
            <Meta label="Updated" value={formatDateTime(user.updated_at)} />
          </CardBody>
        </Card>
      </div>
    </div>
  );
}

function Meta({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="flex items-center gap-2">
      <span className="text-muted-2">{label}:</span>
      <span className="text-text">{value}</span>
    </div>
  );
}
