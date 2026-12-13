import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { workspacesApi } from './workspaces-api';
import { useAuthStore } from '@/auth/auth-store';
import { qk } from '@/lib/query-keys';
import { PageHeader } from '@/components/shared/PageHeader';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { Field, Input } from '@/components/ui/Field';
import { toast } from '@/lib/toast';
import { apiErrorMessage } from '@/components/shared/States';
import type { CreateWorkspaceBody } from '@/types/api';

const COMMON_TIMEZONES = [
  'UTC',
  'America/Los_Angeles',
  'America/New_York',
  'America/Chicago',
  'America/Sao_Paulo',
  'Europe/London',
  'Europe/Berlin',
  'Europe/Paris',
  'Africa/Johannesburg',
  'Asia/Dubai',
  'Asia/Kolkata',
  'Asia/Calcutta',
  'Asia/Singapore',
  'Asia/Tokyo',
  'Asia/Shanghai',
  'Australia/Sydney',
  'Pacific/Auckland',
];

export function WorkspaceCreatePage() {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const refresh = useAuthStore((s) => s.refresh);
  const setUser = useAuthStore((s) => s.setUser);
  const browserTz = useMemo(
    () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
    [],
  );

  const [name, setName] = useState('');
  const [timezone, setTimezone] = useState(browserTz);
  const [industryTag, setIndustryTag] = useState('');
  const [error, setError] = useState<string | null>(null);

  const create = useMutation({
    mutationFn: (body: CreateWorkspaceBody) => workspacesApi.create(body),
    onSuccess: async (ws) => {
      // Refresh /auth/me so the new membership is in the store before we
      // navigate into the workspace shell (WorkspaceProvider reads memberships).
      await refresh();
      const user = useAuthStore.getState().user;
      if (user && !user.memberships.some((membership) => membership.workspace_id === ws.id)) {
        setUser({
          ...user,
          memberships: [
            ...user.memberships,
            {
              membership_id: ws.membership_id,
              workspace_id: ws.id,
              workspace_name: ws.name,
              workspace_slug: ws.slug,
              workspace_logo_url: ws.logo_url,
              workspace_timezone: ws.timezone,
              role: ws.my_role,
            },
          ],
        });
      }
      qc.invalidateQueries({ queryKey: qk.workspaces });
      toast.success('Workspace created');
      navigate(`/w/${ws.id}/dashboard`, { replace: true });
    },
    onError: (err) => setError(apiErrorMessage(err, 'Could not create the workspace.')),
  });

  const onSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!name.trim() || !timezone.trim()) return;
    create.mutate({
      name: name.trim(),
      timezone: timezone.trim(),
      industry_tag: industryTag.trim() || undefined,
    });
  };

  return (
    <div className="mx-auto max-w-xl">
      <PageHeader
        breadcrumb={[{ label: 'Workspaces', to: '/workspaces' }, { label: 'New' }]}
        title="Create a workspace"
        description="You'll become the admin of this workspace automatically."
      />
      <Card>
        <form onSubmit={onSubmit} className="flex flex-col gap-4 p-5">
          {error && (
            <div className="rounded-xl border border-danger-soft bg-danger-soft px-3.5 py-2.5 text-sm text-danger-fg">
              {error}
            </div>
          )}
          <Field label="Workspace name" htmlFor="name" required>
            <Input id="name" required value={name} onChange={(e) => setName(e.target.value)} placeholder="Acme Engineering" autoFocus />
          </Field>
          <Field
            label="Timezone"
            htmlFor="tz"
            required
            hint="Used for daily reports and Today's Pulse."
          >
            <input
              id="tz"
              className="input"
              list="tz-options"
              required
              value={timezone}
              onChange={(e) => setTimezone(e.target.value)}
              placeholder="Asia/Calcutta"
            />
            <datalist id="tz-options">
              {COMMON_TIMEZONES.map((tz) => (
                <option key={tz} value={tz} />
              ))}
            </datalist>
          </Field>
          <Field label="Industry tag (optional)" htmlFor="industry" hint="Up to 50 characters.">
            <Input id="industry" value={industryTag} onChange={(e) => setIndustryTag(e.target.value)} placeholder="fintech" maxLength={50} />
          </Field>
          <div className="flex items-center justify-end gap-2 pt-2">
            <Button variant="secondary" type="button" onClick={() => navigate('/workspaces')}>
              Cancel
            </Button>
            <Button type="submit" loading={create.isPending} disabled={!name.trim() || !timezone.trim()}>
              Create workspace
            </Button>
          </div>
        </form>
      </Card>
    </div>
  );
}
