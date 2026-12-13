import type { DatabaseClient } from '../db/types.js';
import type { MembershipId, UserId, WorkspaceId } from '../types/branded.js';
import type { AuditRepository } from '../../modules/audit/audit.repository.js';

export interface AuditLogInput {
  workspaceId: WorkspaceId | null;
  actorUserId?: UserId | null;
  actorMembershipId?: MembershipId;
  action: string;
  targetType: string | null;
  targetId: string | null;
  payload: Record<string, unknown>;
}

export interface AuditLogRepository {
  insert(input: AuditLogInput, client: DatabaseClient): Promise<void>;
}

export class AuditLogRepositoryAdapter implements AuditLogRepository {
  constructor(private readonly auditRepository: AuditRepository) {}

  async insert(input: AuditLogInput, client: DatabaseClient): Promise<void> {
    const metadata = input.actorMembershipId
      ? { ...input.payload, actorMembershipId: input.actorMembershipId }
      : input.payload;

    await this.auditRepository.insert({
      workspaceId: input.workspaceId,
      actorUserId: input.actorUserId ?? null,
      actionType: input.action,
      targetType: input.targetType,
      targetId: input.targetId,
      priorState: null,
      newState: null,
      metadata,
    }, client);
  }
}
