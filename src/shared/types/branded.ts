/**
 * Branded primitive types (Rules §3.4).
 * Using distinct brands prevents accidentally passing a WorkspaceId where a
 * MembershipId is required, even though both are `string` at runtime.
 *
 * Usage:
 *   const id = row.id as MembershipId;
 *   function doSomething(id: MembershipId) { ... }  // compiler rejects WorkspaceId
 */

export type UserId       = string & { readonly __brand: 'UserId' };
export type WorkspaceId  = string & { readonly __brand: 'WorkspaceId' };
export type MembershipId = string & { readonly __brand: 'MembershipId' };
export type InvitationId = string & { readonly __brand: 'InvitationId' };
export type AuditLogId   = string & { readonly __brand: 'AuditLogId' };

/** Safe cast helpers — use only at system boundaries (DB rows, parsed request params). */
export const toUserId       = (v: string): UserId       => v as UserId;
export const toWorkspaceId  = (v: string): WorkspaceId  => v as WorkspaceId;
export const toMembershipId = (v: string): MembershipId => v as MembershipId;
export const toInvitationId = (v: string): InvitationId => v as InvitationId;

// ---------------------------------------------------------------------------
// Consent domain types
// ---------------------------------------------------------------------------

/** Closed set of consent state values (Rules §4.1). */
export type ConsentState =
  | 'not_invited'
  | 'pending'
  | 'accepted_no_consent'
  | 'individual_consent'
  | 'paused';

/** Which dimension of consent is being checked. */
export type ConsentScope = 'metrics' | 'ai_narrative';

/**
 * The result of ConsentGuard.assertCanView().
 * 'full'           — proceed with named individual data.
 * 'aggregate_only' — caller must project to anonymous form (Rules §4.3).
 */
export type ConsentDecision = 'full' | 'aggregate_only';

/**
 * Opaque token proving that the consent guard was called for a specific
 * (viewer, subject, scope) triple before individual data was accessed.
 *
 * Repository methods that expose individual developer data MUST require a
 * CheckedConsent parameter so the compiler rejects calls that skip the guard
 * (Rules §4.2.3).
 */
export type CheckedConsent = {
  readonly _tag:               'CheckedConsent';
  readonly decision:           ConsentDecision;
  readonly subjectMembershipId: MembershipId;
  readonly scope:              ConsentScope;
};

/** Role values (closed set, Rules §3.4). */
export type Role = 'admin' | 'manager' | 'developer';

/** Invitation lifecycle status derived from timestamps. */
export type InvitationStatus = 'pending' | 'accepted' | 'revoked' | 'expired';
