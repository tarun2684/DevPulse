import { useEffect, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useWorkspace } from '@/auth/WorkspaceContext';
import { useMyConsent, consentApi } from './consent-api';
import { membersApi, useLeave } from '@/features/members/members-api';
import { ConsentAuditDialog } from './ConsentAuditDialog';
import { qk } from '@/lib/query-keys';
import { PageHeader } from '@/components/shared/PageHeader';
import { Card, CardBody, CardHeader } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Field, Input, Toggle } from '@/components/ui/Field';
import { Badge } from '@/components/ui/Badge';
import { ConsentStateBadge } from '@/components/shared/Status';
import { Icon } from '@/components/ui/Icon';
import { FullSpinner } from '@/components/ui/Spinner';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { toast } from '@/lib/toast';
import { apiErrorMessage } from '@/components/shared/States';
import { formatDate, formatRelative } from '@/lib/format';

export function MyPrivacyPage() {
  const ws = useWorkspace();
  const qc = useQueryClient();
  const { data, isLoading, isError } = useMyConsent(ws.workspaceId, ws.membershipId);
  const leave = useLeave(ws.workspaceId, ws.membershipId);

  const [metrics, setMetrics] = useState(false);
  const [ai, setAi] = useState(false);
  const [auditOpen, setAuditOpen] = useState(false);
  const [pauseOpen, setPauseOpen] = useState(false);

  const [leaveStart, setLeaveStart] = useState('');
  const [leaveEnd, setLeaveEnd] = useState('');
  const [leaveReason, setLeaveReason] = useState('');

  useEffect(() => {
    if (data) { setMetrics(data.metrics_consent); setAi(data.ai_narrative_consent); }
  }, [data]);

  const state = data?.state;
  const isActive = state === 'accepted_no_consent' || state === 'individual_consent';
  const isPaused = state === 'paused';
  const togglesDirty = data && (data.metrics_consent !== metrics || data.ai_narrative_consent !== ai);

  const update = useMutation({
    mutationFn: (body: { action: 'update' | 'resume'; metrics_consent: boolean; ai_narrative_consent: boolean }) =>
      consentApi.update(ws.workspaceId, ws.membershipId, body),
    onSuccess: () => { qc.invalidateQueries({ queryKey: qk.myConsent(ws.workspaceId, ws.membershipId) }); toast.success('Consent updated'); },
    onError: (e) => toast.error(apiErrorMessage(e, 'Could not update your consent.')),
  });
  const pause = useMutation({
    mutationFn: () => consentApi.update(ws.workspaceId, ws.membershipId, { action: 'pause' }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: qk.myConsent(ws.workspaceId, ws.membershipId) }); setPauseOpen(false); toast.success('Tracking paused'); },
    onError: (e) => toast.error(apiErrorMessage(e, 'Could not pause tracking.')),
  });
  const logLeave = useMutation({
    mutationFn: () => membersApi.logLeave(ws.workspaceId, ws.membershipId, { startDate: leaveStart, endDate: leaveEnd, reason: leaveReason.trim() || undefined }),
    onSuccess: () => { setLeaveStart(''); setLeaveEnd(''); setLeaveReason(''); leave.refetch(); toast.success('Leave logged'); },
    onError: (e) => toast.error(apiErrorMessage(e, 'Could not log your leave.')),
  });
  const deleteLeave = useMutation({
    mutationFn: (id: string) => membersApi.deleteLeave(ws.workspaceId, id),
    onSuccess: () => { leave.refetch(); toast.success('Leave entry deleted'); },
    onError: (e) => toast.error(apiErrorMessage(e, 'Could not delete the leave entry.')),
  });

  if (isLoading) return <FullSpinner label="Loading your privacy settings" />;
  if (isError || !data) {
    return (
      <div>
        <PageHeader title="My privacy & consent" />
        <Card><div className="p-6"><p className="text-sm text-muted">We couldn't load your consent settings. Managers don't have direct consent access — contact a workspace admin.</p></div></Card>
      </div>
    );
  }

  const leaveItems = leave.data?.items ?? [];

  return (
    <div>
      <PageHeader
        title="My privacy & consent"
        description="You own your data. Control what's shared with your managers, and pause tracking any time."
        actions={<Button variant="secondary" icon="clock" onClick={() => setAuditOpen(true)}>View audit</Button>}
      />

      <div className="grid gap-5 lg:grid-cols-2">
        <Card>
          <CardHeader title="Consent state" description="How your engineering data is handled in this workspace." />
          <CardBody className="flex flex-col gap-4">
            <div className="flex items-center justify-between rounded-xl border border-border bg-surface-2 px-4 py-3">
              <span className="text-sm text-muted">Current state</span>
              <ConsentStateBadge state={data.state} />
            </div>

            {(isActive || isPaused) && (
              <div className="flex flex-col gap-3 rounded-xl border border-border bg-surface p-4">
                <ConsentToggle
                  title="Metrics consent"
                  desc="Share metric drill-downs (commits, PRs, activity) with your managers."
                  checked={metrics}
                  onChange={setMetrics}
                  disabled={!isActive && !isPaused}
                />
                <ConsentToggle
                  title="AI narrative consent"
                  desc="Share AI-generated weekly narratives about your work with your managers."
                  checked={ai}
                  onChange={setAi}
                  disabled={!isActive && !isPaused}
                />
                {isPaused && (
                  <Button icon="play" onClick={() => update.mutate({ action: 'resume', metrics_consent: metrics, ai_narrative_consent: ai })} loading={update.isPending}>
                    Resume tracking
                  </Button>
                )}
                {isActive && togglesDirty && (
                  <Button onClick={() => update.mutate({ action: 'update', metrics_consent: metrics, ai_narrative_consent: ai })} loading={update.isPending}>
                    Save consent
                  </Button>
                )}
              </div>
            )}

            {isActive && (
              <Button variant="secondary" icon="pause" onClick={() => setPauseOpen(true)}>
                Pause tracking
              </Button>
            )}

            {(state === 'pending' || state === 'not_invited') && (
              <div className="flex items-start gap-2 rounded-xl border border-border bg-surface-2 px-4 py-3 text-sm text-muted">
                <Icon name="info" size={16} className="mt-0.5 shrink-0" />
                {state === 'pending'
                  ? 'Your consent invitation is pending. You can set your choices after accepting the invitation.'
                  : 'No consent invitation has been sent yet. Ask a workspace admin to invite you.'}
              </div>
            )}

            <div className="flex flex-wrap gap-2 text-xs text-muted-2">
              {data.consent_granted_at && <Badge tone="success">Granted {formatRelative(data.consent_granted_at)}</Badge>}
              {data.paused_at && <Badge tone="neutral">Paused {formatRelative(data.paused_at)}</Badge>}
              {data.updated_at && <span>Updated {formatRelative(data.updated_at)}</span>}
            </div>
          </CardBody>
        </Card>

        <Card>
          <CardHeader title="Leave" description="Record time away so it's reflected in your activity." />
          <CardBody className="flex flex-col gap-4">
            {leaveItems.length === 0 ? (
              <p className="text-sm text-muted-2">No leave recorded.</p>
            ) : (
              <ul className="flex flex-col divide-y divide-border">
                {leaveItems.map((l) => (
                  <li key={l.id} className="flex items-center gap-2 py-2.5 first:pt-0 last:pb-0">
                    <Icon name="calendar" size={15} className="text-muted" />
                    <span className="flex-1 text-sm text-text">{formatDate(l.start_date)} → {formatDate(l.end_date)}</span>
                    {l.reason && <span className="truncate text-xs text-muted-2">{l.reason}</span>}
                    <Button size="sm" variant="ghost" icon="trash" onClick={() => deleteLeave.mutate(l.id)} loading={deleteLeave.isPending && deleteLeave.variables === l.id} />
                  </li>
                ))}
              </ul>
            )}
            <div className="grid grid-cols-2 gap-2 border-t border-border pt-3">
              <Field label="Start" htmlFor="ms"><Input id="ms" type="date" value={leaveStart} onChange={(e) => setLeaveStart(e.target.value)} /></Field>
              <Field label="End" htmlFor="me"><Input id="me" type="date" value={leaveEnd} min={leaveStart} onChange={(e) => setLeaveEnd(e.target.value)} /></Field>
            </div>
            <Field label="Reason (optional)" htmlFor="mr">
              <Input id="mr" value={leaveReason} onChange={(e) => setLeaveReason(e.target.value)} placeholder="Annual leave" />
            </Field>
            <Button size="sm" className="self-start" icon="plus" disabled={!leaveStart || !leaveEnd} loading={logLeave.isPending} onClick={() => logLeave.mutate()}>Log leave</Button>
          </CardBody>
        </Card>
      </div>

      <ConsentAuditDialog open={auditOpen} onClose={() => setAuditOpen(false)} ws={ws.workspaceId} membershipId={ws.membershipId} />
      <ConfirmDialog
        open={pauseOpen}
        title="Pause tracking?"
        message="New data collection stops immediately. Your existing history is retained. You can resume any time and re-choose your consent."
        confirmLabel="Pause tracking"
        danger
        loading={pause.isPending}
        onConfirm={() => pause.mutate()}
        onClose={() => setPauseOpen(false)}
      />
    </div>
  );
}

function ConsentToggle({
  title,
  desc,
  checked,
  onChange,
  disabled,
}: {
  title: string;
  desc: string;
  checked: boolean;
  onChange: (v: boolean) => void;
  disabled?: boolean;
}) {
  return (
    <div className="flex items-center justify-between gap-4">
      <div className="min-w-0">
        <p className="text-sm font-medium text-text">{title}</p>
        <p className="text-xs text-muted-2">{desc}</p>
      </div>
      <Toggle checked={checked} onChange={onChange} disabled={disabled} label={title} />
    </div>
  );
}
