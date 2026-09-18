/**
 * Scene-level lifecycle for selective repair and asset versioning.
 */
export const SCENE_STATUSES = [
  "pending",
  "planned",
  "generating",
  "assembled",
  "validating",
  "completed",
  "failed",
  "repair_queued",
] as const;

export type SceneStatus = (typeof SCENE_STATUSES)[number];

export function isTerminalSceneStatus(status: SceneStatus): boolean {
  return status === "completed" || status === "failed";
}
