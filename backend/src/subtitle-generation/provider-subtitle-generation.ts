import type { Scene } from "@prisma/client";
import { generateHeuristicSubtitleTrack } from "./heuristic-subtitle-generation.js";

export type SubtitleFailureClass =
  | "character_drift"
  | "environment_drift"
  | "framing_failure"
  | "low_emotional_clarity"
  | "motion_mismatch";

export type SubtitleProviderRequest = {
  outputRoot: string;
  projectId: string;
  scene: Scene;
  language: string;
  lines: string[];
  estimatedDurationSec: number;
  attempt: number;
  variant: "primary" | "fallback";
};

export async function generateSceneSubtitleTrack(
  req: SubtitleProviderRequest,
) {
  return generateHeuristicSubtitleTrack({
    outputRoot: req.outputRoot,
    projectId: req.projectId,
    sceneId: req.scene.id,
    language: req.language,
    lines: req.lines,
    estimatedDurationSec: req.estimatedDurationSec,
    attempt: req.attempt,
    variant: req.variant,
  });
}
