/**
 * forecasts.service.ts — read path for Module 4.6 Forecasting (PRD §4.6).
 *
 * `forecasts` is a current-value table (UPSERT on weekly recompute) — list
 * always returns the latest forecast per (kind, subject_type, subject_id).
 *
 * Plan gating (PRD §12.1): forecasting is Growth-plan only. Starter/Free
 * workspaces get `plan_eligible: false` and an empty `items` array — never a
 * 403, since the dashboard needs to render the upgrade prompt itself.
 *
 * Consent: `inactivity` forecasts already carry a consent-resolved
 * `subjectLabel` ("a team member" or the developer's real name) baked into
 * `result` at compute time by ForecastingService — `subject_name` for
 * subject_type='developer' is always null here (the label lives inside
 * `result.inactivity.subjectLabel`, Rules §4.2.1).
 */

import type { WorkspaceId } from '../../shared/types/branded.js';
import type { ProjectId } from '../projects/projects.repository.js';
import type { AiGateService } from './ai-gate.service.js';
import type { ForecastsRepository, ListForecastsFilters, ForecastRow } from './forecasts.repository.js';
import type { Forecast } from './llm-provider.interface.js';
import type { ProjectsRepository } from '../projects/projects.repository.js';

export interface ForecastsServiceDeps {
  aiGate:        AiGateService;
  forecastsRepo: ForecastsRepository;
  projectsRepo:  ProjectsRepository;
}

export interface ProjectedForecast {
  id:           string;
  kind:         ForecastRow['kind'];
  subject_type: ForecastRow['subject_type'];
  subject_id:   string;
  subject_name: string | null;
  result:       Forecast;
  confidence:   ForecastRow['confidence'];
  computed_at:  string;
}

export class ForecastsService {
  constructor(private readonly deps: ForecastsServiceDeps) {}

  /**
   * @example
   * const { items, planEligible } = await service.list(wsId, { kind: 'pace' });
   */
  async list(
    workspaceId: WorkspaceId,
    filters: ListForecastsFilters,
  ): Promise<{ items: ProjectedForecast[]; planEligible: boolean }> {
    const planEligible = await this.deps.aiGate.isForecastingAllowed(workspaceId);
    if (!planEligible) return { items: [], planEligible: false };

    const rows = await this.deps.forecastsRepo.listForWorkspace(workspaceId, filters);
    const items = await Promise.all(rows.map((row) => this.#project(workspaceId, row)));

    return { items, planEligible: true };
  }

  async #project(workspaceId: WorkspaceId, row: ForecastRow): Promise<ProjectedForecast> {
    const base = {
      id:          row.id,
      kind:        row.kind,
      result:      row.result,
      confidence:  row.confidence,
      computed_at: row.computed_at.toISOString(),
    };

    if (row.subject_type === 'project') {
      const project = await this.deps.projectsRepo.findById(row.subject_id as ProjectId, workspaceId);
      return {
        ...base,
        subject_type: 'project',
        subject_id:   row.subject_id,
        subject_name: project?.name ?? null,
      };
    }

    return {
      ...base,
      subject_type: row.subject_type,
      subject_id:   row.subject_id,
      subject_name: null,
    };
  }
}
