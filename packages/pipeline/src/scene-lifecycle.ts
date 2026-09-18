import type { SceneStatus } from "./scene-status.js";

/**
 * Allowed scene status transitions for orchestration (repair loops back into generating).
 */
export const SCENE_STATUS_TRANSITIONS: Readonly<
  Record<SceneStatus, readonly SceneStatus[]>
> = {
  pending: ["planned", "failed"],
  planned: ["generating", "failed", "repair_queued"],
  generating: ["assembled", "failed", "repair_queued"],
  assembled: ["validating", "failed", "repair_queued"],
  validating: ["completed", "failed", "repair_queued"],
  completed: ["repair_queued"],
  failed: ["repair_queued", "planned", "generating"],
  repair_queued: ["planned", "generating", "failed"],
};

export function canTransitionScene(
  from: SceneStatus,
  to: SceneStatus,
): boolean {
  return SCENE_STATUS_TRANSITIONS[from].includes(to);
}
