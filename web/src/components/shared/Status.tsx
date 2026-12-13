import { Badge } from '@/components/ui/Badge';
import type { ConsentState, MembershipStatus, ProjectStatus, WorkspaceRole } from '@/types/api';

export function RoleBadge({ role }: { role: WorkspaceRole }) {
  const tone = role === 'admin' ? 'primary' : role === 'manager' ? 'info' : 'neutral';
  return <Badge tone={tone}>{role}</Badge>;
}

export function ConsentStateBadge({ state }: { state: ConsentState | null }) {
  if (!state) return <Badge tone="neutral">—</Badge>;
  switch (state) {
    case 'individual_consent':
      return <Badge tone="success" dot>Consent given</Badge>;
    case 'accepted_no_consent':
      return <Badge tone="info" dot>Accepted</Badge>;
    case 'pending':
      return <Badge tone="warning" dot>Pending</Badge>;
    case 'not_invited':
      return <Badge tone="neutral">Not invited</Badge>;
    case 'paused':
      return <Badge tone="neutral" dot>Paused</Badge>;
    default:
      return <Badge tone="neutral">{state}</Badge>;
  }
}

export function MembershipStatusBadge({ status }: { status: MembershipStatus }) {
  switch (status) {
    case 'active':
      return <Badge tone="success" dot>Active</Badge>;
    case 'invited':
      return <Badge tone="warning" dot>Invited</Badge>;
    case 'removed':
      return <Badge tone="neutral">Removed</Badge>;
    default:
      return <Badge tone="neutral">{status}</Badge>;
  }
}

export function InvitationStatusBadge({ status }: { status: 'pending' | 'accepted' | 'revoked' | 'expired' }) {
  switch (status) {
    case 'pending':
      return <Badge tone="warning" dot>Pending</Badge>;
    case 'accepted':
      return <Badge tone="success" dot>Accepted</Badge>;
    case 'revoked':
      return <Badge tone="neutral">Revoked</Badge>;
    case 'expired':
      return <Badge tone="danger" dot>Expired</Badge>;
    default:
      return <Badge tone="neutral">{status}</Badge>;
  }
}

export function ProjectStatusBadge({ status }: { status: ProjectStatus }) {
  switch (status) {
    case 'active':
      return <Badge tone="success" dot>Active</Badge>;
    case 'archived':
      return <Badge tone="neutral">Archived</Badge>;
    case 'pending_delete':
      return <Badge tone="danger" dot>Pending delete</Badge>;
    default:
      return <Badge tone="neutral">{status}</Badge>;
  }
}

export function GitPlatformBadge({ platform }: { platform: 'github' | 'gitlab' }) {
  return (
    <span className="inline-flex items-center gap-1.5 text-xs font-medium text-muted">
      <span className={platform === 'github' ? 'text-text' : 'text-[#fc6d26]'}>
        {platform === 'github' ? '⌥' : '🦊'}
      </span>
      {platform === 'github' ? 'GitHub' : 'GitLab'}
    </span>
  );
}
