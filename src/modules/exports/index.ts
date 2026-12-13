/**
 * exports/index.ts — Public surface for Module 13.2 Export Options.
 *
 * Only export what other modules need to wire up routes or inject dependencies.
 * Internal implementation details (SQL loaders, row types) stay private to the module.
 */

export { ExportsRepository }        from './exports.repository.js';
export type { ExportJobId }         from './exports.repository.js';

export { ExportsService }           from './exports.service.js';
export type { ExportsServiceDeps, ExportJobData } from './exports.service.js';

export { ObjectStorageAdapter }     from './object-storage.interface.js';
export { exportArtifactKey }        from './object-storage.interface.js';
export type {
  PutObjectOptions,
  GetSignedUrlOptions,
  DeleteObjectOptions,
  GdprExportStorageAdapter,
}                                   from './object-storage.interface.js';

export { createExport, getExport, listExports } from './exports.controller.js';

export {
  EXPORT_KINDS,
  EXPORT_STATUSES,
  ExportKindSchema,
  ExportScopeSchema,
  ExportJobDetailSchema,
  ExportJobSummarySchema,
  ExportsListQuerySchema,
}                                   from './exports.schemas.js';
export type {
  ExportKind,
  ExportStatus,
  ExportScope,
  ExportJobDetail,
  ExportJobSummary,
  ExportsListResponse,
  CreateExportResponse,
}                                   from './exports.schemas.js';

export {
  EXPORT_HANDLERS,
  handleExportCleanup,
}                                   from './exports.worker.js';
