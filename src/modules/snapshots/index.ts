/**
 * snapshots/index.ts — Public surface for Module 13.4 Shareable Snapshots.
 */

export { SnapshotsRepository }     from './snapshots.repository.js';
export type { SnapshotId, SnapshotFullRow, SnapshotManagementRow, InsertSnapshotParams } from './snapshots.repository.js';

export { SnapshotsService }        from './snapshots.service.js';
export type { SnapshotsServiceDeps } from './snapshots.service.js';

export {
  createSnapshot,
  listSnapshots,
  getSnapshot,
  extendSnapshot,
  revokeSnapshot,
  deleteSnapshot,
}                                  from './snapshots.controller.js';

export { handleSnapshotCleanup }   from './snapshots.worker.js';
export type { SnapshotsWorkerDeps, SnapshotCleanupJobData } from './snapshots.worker.js';

export {
  VIEW_KINDS,
  ViewKindSchema,
  SnapshotScopeSchema,
  CreateSnapshotRequestSchema,
  ExtendSnapshotRequestSchema,
  SnapshotsListQuerySchema,
}                                  from './snapshots.schemas.js';
export type {
  ViewKind,
  SnapshotScope,
  CreateSnapshotRequest,
  ExtendSnapshotRequest,
  CreateSnapshotResponse,
  PublicSnapshotResponse,
  SnapshotSummary,
  SnapshotsListResponse,
}                                  from './snapshots.schemas.js';
