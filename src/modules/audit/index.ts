/**
 * audit/index.ts — Public API for the audit module.
 *
 * Write path (used by every other module to record audit events):
 *   AuditRepository + AuditEventInput + AuditActionType
 *
 * Read path (used by the admin HTTP router only):
 *   AuditService + AuditReadRepository + controller factories
 *
 * Worker registration (used by app startup):
 *   makeAuditRetentionProcessor + registerAuditRetentionJob + AUDIT_QUEUE_NAME
 *
 * Rules §7.4 — only exported symbols are part of the public API.
 * Anything not listed here is private to this module.
 */

// Write-side
export { AuditRepository }         from './audit.repository.js';
export type { AuditEventInput }    from './audit.repository.js';

// Taxonomy
export { AuditActionType }         from './types.js';
export type { AuditActionType as AuditActionTypeValue, AuditLogRow, AuditCursor }
                                   from './types.js';

// Read-side (admin only — do not import in non-admin modules)
export { AuditReadRepository }     from './audit-read.repository.js';
export type { AuditLogPageParams, AuditSummaryRow }
                                   from './audit-read.repository.js';

// Service
export { AuditService, redactMetadata } from './audit.service.js';

// Controller factories
export {
  makeListHandler,
  makeSummaryHandler,
  makeExportHandler,
} from './audit.controller.js';

// Schemas (for router and test use)
export {
  AuditLogListQuerySchema,
  AuditLogSummaryQuerySchema,
  AuditLogExportBodySchema,
  AuditLogListResponseSchema,
  AuditLogSummaryResponseSchema,
  AuditLogExportResponseSchema,
  ZodAuditActionType,
} from './audit.schemas.js';

// Worker
export {
  AUDIT_QUEUE_NAME,
  AUDIT_RETENTION_JOB_NAME,
  AUDIT_RETENTION_JOB_OPTIONS,
  AUDIT_WORKER_OPTIONS,
  makeAuditRetentionProcessor,
  registerAuditRetentionJob,
} from './audit.worker.js';
