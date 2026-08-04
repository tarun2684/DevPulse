export { GoalsController }   from './goals.controller.js';
export { GoalsService }      from './goals.service.js';
export type { GoalsServiceDeps } from './goals.service.js';
export { GoalsRepository }   from './goals.repository.js';
export { runGoalProgressJob } from './goal-progress.worker.js';
export type { GoalProgressWorkerDeps } from './goal-progress.worker.js';
export type {
  GoalKind,
  GoalPeriodType,
  GoalStatus,
  GoalProgress,
  Goal,
  CreateGoalBody,
  UpdateGoalBody,
  ListGoalsQuery,
  ListGoalsResponse,
  MePreferences,
  UpdatePreferencesBody,
} from './goals.schemas.js';
