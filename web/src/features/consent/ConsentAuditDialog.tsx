import { Modal } from '@/components/ui/Modal';
import { Spinner } from '@/components/ui/Spinner';
import { ErrorState } from '@/components/shared/States';
import { useConsentAudit } from './consent-api';
import { formatDateTime } from '@/lib/format';
import type { ConsentAuditEntry } from '@/types/api';

interface Snapshot {
  state?: string;
  metrics_consent?: boolean;
  ai_narrative_consent?: boolean;
}

function SnapshotRow({ label, snap }: { label: string; snap: Record<string, unknown> | null }) {
  if (!snap) return <span className="text-xs text-muted-2">{label}: —</span>;
  const s = snap as Snapshot;
  return (
    <span className="text-xs text-muted">
      {label}: {typeof s.metrics_consent === 'boolean' ? (s.metrics_consent ? 'metrics ✓' : 'metrics ✗') : ''}
      {typeof s.ai_narrative_consent === 'boolean' ? (s.ai_narrative_consent ? ', AI ✓' : ', AI ✗') : ''}
    </span>
  );
}

function entryTitle(action: string): string {
  const map: Record<string, string> = {
    'consent.update': 'Consent updated',
    'consent.pause': 'Tracking paused',
    'consent.resume': 'Tracking resumed',
    'consent.accepted': 'Invitation accepted',
    'consent.invitation_resent': 'Consent invitation resent',
  };
  return map[action] ?? action.replace('consent.', 'Consent ');
}

export function ConsentAuditDialog({
  open,
  onClose,
  ws,
  membershipId,
}: {
  open: boolean;
  onClose: () => void;
  ws: string;
  membershipId: string;
}) {
  const { data, isLoading, isError, refetch } = useConsentAudit(ws, membershipId, open);
  const items = data?.items ?? [];

  return (
    <Modal open={open} onClose={onClose} title="Consent audit trail" description="Every change to this member's consent, in order." size="lg">
      {isLoading && <div className="flex justify-center py-8"><Spinner /></div>}
      {isError && <ErrorState onRetry={() => refetch()} />}
      {!isLoading && !isError && items.length === 0 && (
        <p className="py-8 text-center text-sm text-muted-2">No consent changes recorded yet.</p>
      )}
      {items.length > 0 && (
        <ol className="relative ml-1 border-l border-border pl-5">
          {items.map((item: ConsentAuditEntry) => (
            <li key={item.audit_id} className="mb-4 last:mb-0">
              <span className="absolute -left-[5px] mt-1 h-2.5 w-2.5 rounded-full bg-primary" />
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-sm font-medium text-text">{entryTitle(item.action_type)}</p>
                <time className="text-xs text-muted-2">{formatDateTime(item.created_at)}</time>
              </div>
              <div className="mt-1 flex flex-col gap-0.5">
                {item.prior_state && <SnapshotRow label="From" snap={item.prior_state} />}
                {item.new_state && <SnapshotRow label="To" snap={item.new_state} />}
                {item.actor_full_name && (
                  <span className="text-xs text-muted-2">by {item.actor_full_name}</span>
                )}
              </div>
            </li>
          ))}
        </ol>
      )}
    </Modal>
  );
}
