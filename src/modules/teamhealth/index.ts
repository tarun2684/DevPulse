/**
 * teamhealth module public surface (Rules §7.4).
 *
 * Imports from outside this module MUST go through this file.
 * Anything not exported here is private to the module.
 */

// Schemas
export {
  EnergyBandSchema,
  WipGrowthDirectionSchema,
  TeamPulseQuerySchema,
  TeamPulseSnapshotSchema,
  TeamPulseListResponseSchema,
} from './team-pulse.schemas.js';
export type {
  EnergyBand,
  WipGrowthDirection,
  TeamPulseQuery,
  TeamPulseSnapshot,
  TeamPulseListResponse,
} from './team-pulse.schemas.js';

// Repository
export { TeamPulseRepository } from './team-pulse.repository.js';
export type {
  TeamPulseSnapshotRow,
  TeamAggregateForPulseRow,
  CycleTimePercentilesRow,
  UpsertTeamPulseSnapshotParams,
} from './team-pulse.repository.js';

// Service
export { TeamPulseService } from './team-pulse.service.js';
export type { TeamPulseCache } from './team-pulse.service.js';
// Pure helpers exported for unit tests
export {
  computeActivityScore,
  computeConsistencyScore,
  computeCollaborationScore,
  computeDailyCV,
  deriveEnergyBand,
  deriveWipGrowthDirection,
} from './team-pulse.service.js';

// Worker
export {
  dispatchTeamPulseJob,
  schedulePulseTrigger,
  computeNextPulseAt,
} from './team-pulse.worker.js';
export type {
  PulseTriggerJobData,
  PulseComputeJobData,
  TeamPulseWorkerDeps,
} from './team-pulse.worker.js';

// Controller
export { TeamPulseController } from './team-pulse.controller.js';

// Module 15.2 — Collaboration Graph
export { CollabGraphRepository } from './collab-graph.repository.js';
export type {
  RawEdgeRow,
  EdgeWithNamesRow,
  DensityRow,
} from './collab-graph.repository.js';

export { CollabGraphService } from './collab-graph.service.js';
export type { CollabGraphServiceDeps } from './collab-graph.service.js';

export {
  CollabGraphQuerySchema,
  CollabNodeSchema,
  CollabEdgeSchema,
  ReviewSiloSchema,
  ReviewBottleneckSchema,
  CollabGraphMetadataSchema,
  CollabGraphResponseSchema,
  CollabGraphDensityResponseSchema,
  CollabGraphAnyResponseSchema,
} from './collab-graph.schemas.js';
export type {
  CollabGraphQuery,
  CollabNode,
  CollabEdge,
  ReviewSilo,
  ReviewBottleneck,
  CollabGraphMetadata,
  CollabGraphResponse,
  CollabGraphDensityResponse,
  CollabGraphAnyResponse,
} from './collab-graph.schemas.js';

export {
  dispatchCollabJob,
  scheduleCollabTrigger,
  computeNextCollabAt,
} from './collab-graph.worker.js';
export type {
  CollabTriggerJobData,
  CollabComputeJobData,
  CollabWorkerDeps,
} from './collab-graph.worker.js';

export { CollabGraphController } from './collab-graph.controller.js';

// Module 15.4 — Workload Balance Insights
export { WorkloadBalanceRepository } from './workload-balance.repository.js';
export type {
  WorkloadWeeklyRow,
  WorkloadProjectRow,
  WorkloadInputs,
} from './workload-balance.repository.js';

export { WorkloadBalanceService } from './workload-balance.service.js';
export type {
  WorkloadAssessResult,
  WorkloadBalanceServiceDeps,
} from './workload-balance.service.js';

export {
  handleWorkloadAssess,
  scheduleWorkloadAssess,
  computeNextWorkloadAt,
} from './workload-balance.worker.js';
export type {
  WorkloadAssessJobData,
  WorkloadWorkerDeps,
} from './workload-balance.worker.js';

// Module 15.3 — Bottleneck Detection
export { BottleneckRepository } from './bottleneck.repository.js';
export type {
  StuckPrsRow,
  TopReviewerRow,
  ProjectConcentrationRow,
} from './bottleneck.repository.js';

export { BottleneckService } from './bottleneck.service.js';
export type {
  BottleneckServiceDeps,
  BottleneckScanResult,
} from './bottleneck.service.js';

export {
  handleBottleneckScan,
  scheduleBottleneckScan,
  computeNextBottleneckScanAt,
} from './bottleneck.worker.js';
export type {
  BottleneckScanJobData,
  BottleneckWorkerDeps,
} from './bottleneck.worker.js';
