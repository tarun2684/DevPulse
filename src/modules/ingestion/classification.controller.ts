/**
 * classification.controller.ts — Admin API for Module 2.6 Classification.
 *
 * Routes (admin-only, workspace-scoped):
 *   GET  /workspaces/:id/commits/:commitId/classification          — view classification
 *   POST /workspaces/:id/commits/:commitId/classification/override — manual override
 *
 * Rules §4.2: ConsentGuard enforced — commit data is linked to individual developers.
 * Rules §7.1: Override writes audit_log in same TX (done in service).
 */

import type { Request, Response, NextFunction } from 'express';
import { AppError }                              from '../../shared/errors/codes.js';
import { OverrideClassificationBodySchema }      from './classification.schemas.js';
import type { ClassificationService }            from './classification.service.js';
import type { ClassificationRepository }         from './classification.repository.js';
import type {
  CommitClassificationResponse,
  OverrideClassificationResponse,
} from './classification.schemas.js';
import type { ConsentGuard, ViewerContext }       from '../consent/consent.guard.js';
import type { MembershipId, WorkspaceId }         from '../../shared/types/branded.js';

export class ClassificationController {
  constructor(
    private readonly classificationService: ClassificationService,
    private readonly classificationRepo:    ClassificationRepository,
    private readonly consentGuard:          ConsentGuard,
  ) {}

  /**
   * GET /workspaces/:id/commits/:commitId/classification
   *
   * Returns the current classification for a commit, including the low-confidence
   * qualifier flag that reports and dashboards must honour.
   *
   * ConsentGuard enforced on the membership linked to the commit's author.
   *
   * @example
   * GET /api/v1/workspaces/ws-uuid/commits/commit-uuid/classification
   *
   * 200: { "classification": CommitClassificationResponse }
   * 403: CONSENT_NOT_GRANTED | TRACKING_PAUSED
   * 404: COMMIT_NOT_FOUND
   */
  getClassification = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const { id: workspaceId, commitId } = req.params as { id: string; commitId: string };

      const commit = await this.classificationRepo.findCommitById(commitId!, workspaceId);
      if (!commit) throw new AppError('COMMIT_NOT_FOUND', { commitId });

      // ConsentGuard: enforce consent for the commit's linked author (Rules §4.2).
      // Unresolved authors (null author_membership_id) bypass the check.
      if (commit.author_membership_id) {
        const viewer: ViewerContext = {
          membershipId: (req as unknown as { membership?: { id: MembershipId } })
            .membership?.id ?? '' as MembershipId,
          userId:      (req as unknown as { user?: { id: string } }).user?.id ?? '',
          role:        (req as unknown as { user?: { role: string } }).user?.role as unknown as import('../../shared/types/branded.js').Role ?? 'admin',
          workspaceId: workspaceId as WorkspaceId,
        };
        await this.consentGuard.assertCanView(
          viewer,
          commit.author_membership_id as MembershipId,
          'metrics',
        );
      }

      const response: CommitClassificationResponse = {
        commitId:         commit.id,
        sha:              commit.sha,
        intentTag:        commit.intent_tag,
        intentConfidence: commit.intent_confidence,
        lowConfidence:    commit.intent_low_confidence,
        overriddenBy:     commit.intent_overridden_by,
        overrideAt:       commit.intent_override_at?.toISOString() ?? null,
      };

      res.json({ classification: response });
    } catch (err) {
      next(err);
    }
  };

  /**
   * POST /workspaces/:id/commits/:commitId/classification/override
   *
   * Admin manually overrides the AI classification.
   * The override is stored with the actor ID and timestamp for prompt tuning.
   * Writes audit_log in the same TX (handled in service).
   *
   * @example
   * POST /api/v1/workspaces/ws-uuid/commits/commit-uuid/classification/override
   * { "tag": "bugfix" }
   *
   * 200: { "classification": OverrideClassificationResponse }
   * 400: VALIDATION_ERROR (unknown tag)
   * 404: COMMIT_NOT_FOUND
   */
  overrideClassification = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const { id: workspaceId, commitId } = req.params as { id: string; commitId: string };
      const actorId = (req as unknown as { user?: { id: string } }).user?.id;
      if (!actorId) throw new AppError('UNAUTHENTICATED', {});

      const body = OverrideClassificationBodySchema.parse(req.body);

      await this.classificationService.overrideClassification({
        commitId:    commitId!,
        workspaceId,
        newTag:      body.tag,
        actorId,
      });

      const updated = await this.classificationRepo.findCommitById(commitId!, workspaceId);
      if (!updated) throw new AppError('COMMIT_NOT_FOUND', { commitId });

      const response: OverrideClassificationResponse = {
        commitId:    updated.id,
        tag:         body.tag,
        overriddenBy: actorId,
        overrideAt:  updated.intent_override_at?.toISOString() ?? new Date().toISOString(),
      };

      res.json({ classification: response });
    } catch (err) {
      next(err);
    }
  };
}
