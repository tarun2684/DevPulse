/**
 * kudos module — public surface (Rules §7.4).
 *
 * Module 9.5 — Kudos and Peer Recognition (PRD §9.5).
 * Kudos are the ONE exception to the Module-9 private rule: workspace-visible.
 * Available on all plans (Free / Starter / Growth).
 */

export { KudosController } from './kudos.controller.js';
export { KudosService }    from './kudos.service.js';
export { KudosRepository } from './kudos.repository.js';
export type {
  KudosItem,
  SendKudosBody,
  SendKudosResponse,
  MyKudosResponse,
  TeamKudosSummary,
  KudosTargetKind,
} from './kudos.schemas.js';
