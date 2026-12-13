import { useState } from 'react';
import { useWorkspace } from '@/auth/WorkspaceContext';
import { useConsentStates, consentApi, useInvalidateConsent } from './consent-api';
import { ConsentAuditDialog } from './ConsentAuditDialog';
import { PageHeader } from '@/components/shared/PageHeader';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Select, Field } from '@/components/ui/Field';
import { Avatar } from '@/components/ui/Avatar';
import { RoleBadge, ConsentStateBadge } from '@/components/shared/Status';
import { EmptyState } from '@/components/ui/EmptyState';
import { ErrorState, apiErrorMessage } from '@/components/shared/States';
import { Badge } from '@/components/ui/Badge';
import { useMutation } from '@tanstack/react-query';
import { formatRelative } from '@/lib/format';
import { toast } from '@/lib/toast';
import type { ConsentState } from '@/types/api';

const STATE_LABELS: { key: ConsentState; label: string; tone: 'neutral' | 'warning' | 'info' | 'success' | 'danger' }[] = [
  { key: 'individual_consent', label: 'Consent given', tone: 'success' },
  { key: 'accepted_no_consent', label: 'Accepted, no consent', tone: 'info' },
  { key: 'pending', label: 'Pending', tone: 'warning' },
  { key: 'paused', label: 'Paused', tone: 'neutral' },
  { key: 'not_invited', label: 'Not invited', tone: 'neutral' },
];

export function ConsentOverviewPage() {
  const ws = useWorkspace();
  const invalidate = useInvalidateConsent(ws.workspaceId);
  const [state, setState] = useState<ConsentState | ''>('');
  const [auditFor, setAuditFor] = useState<string | null>(null);

  const { data, isLoading, isError, refetch } = useConsentStates(ws.workspaceId, { state: state || undefined });

  const resend = useMutation({
    mutationFn: (membershipId: string) => consentApi.resend(ws.workspaceId, membershipId),
    onSuccess: () => { invalidate(); toast.success('Consent invitation resent'); },
    onError: (e) => toast.error(apiErrorMessage(e, 'Could not resend the consent invitation.')),
  });

  const summary = data?.summary;
  const items = data?.items ?? [];

  return (
    <div>
      <PageHeader
        title="Consent overview"
        description="Each developer controls their own consent. Admins can view states and resend invitations, never override decisions."
      />

      {summary && (
        <div className="mb-5 grid grid-cols-2 gap-3 sm:grid-cols-5">
          {STATE_LABELS.map((s) => (
            <Card key={s.key} className="p-4">
              <p className="text-xs font-medium text-muted">{s.label}</p>
              <p className="mt-1 text-2xl font-semibold text-text">{summary[s.key] ?? 0}</p>
            </Card>
          ))}
        </div>
      )}

      <Card className="mb-4">
        <div className="flex items-end gap-3 p-4">
          <Field label="Filter by state" htmlFor="c-filter" className="w-48">
            <Select id="c-filter" value={state} onChange={(e) => setState(e.target.value as ConsentState | '')}>
              <option value="">All states</option>
              {STATE_LABELS.map((s) => (
                <option key={s.key} value={s.key}>{s.label}</option>
              ))}
            </Select>
          </Field>
        </div>
      </Card>

      {isLoading && <div className="grid gap-2">{Array.from({ length: 4 }).map((_, i) => <div key={i} className="card h-16 skeleton" />)}</div>}
      {isError && <ErrorState onRetry={() => refetch()} />}
      {!isLoading && !isError && items.length === 0 && (
        <Card><EmptyState icon="shield" title="No members in this state" /></Card>
      )}

      <div className="flex flex-col gap-2">
        {items.map((m) => (
          <Card key={m.membership_id} className="flex items-center gap-3 p-3.5">
            <Avatar name={m.full_name} size={40} />
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-medium text-text">{m.full_name}</p>
              <p className="truncate text-xs text-muted-2">{m.email ?? 'Email hidden'}</p>
            </div>
            <div className="hidden items-center gap-2 sm:flex">
              <RoleBadge role={m.role} />
            </div>
            <div className="hidden flex-col items-end gap-1 sm:flex">
              <ConsentStateBadge state={m.consent_state} />
              <div className="flex gap-1">
                <Badge tone={m.metrics_consent ? 'success' : 'neutral'}>M</Badge>
                <Badge tone={m.ai_narrative_consent ? 'success' : 'neutral'}>AI</Badge>
              </div>
            </div>
            <span className="hidden w-24 text-right text-xs text-muted-2 lg:block">
              {m.consent_last_updated_at ? formatRelative(m.consent_last_updated_at) : '—'}
            </span>
            <div className="flex items-center gap-1">
              {(m.consent_state === 'not_invited' || m.consent_state === 'pending') && (
                <Button size="sm" variant="ghost" icon="send" title="Resend consent invitation" onClick={() => resend.mutate(m.membership_id)} loading={resend.isPending && resend.variables === m.membership_id}>Resend</Button>
              )}
              <Button size="sm" variant="ghost" icon="clock" onClick={() => setAuditFor(m.membership_id)}>Audit</Button>
            </div>
          </Card>
        ))}
      </div>

      <ConsentAuditDialog open={!!auditFor} onClose={() => setAuditFor(null)} ws={ws.workspaceId} membershipId={auditFor ?? ''} />
    </div>
  );
}
