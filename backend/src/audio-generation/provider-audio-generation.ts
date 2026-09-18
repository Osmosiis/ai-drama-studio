import type { Scene } from "@prisma/client";
import { generateHeuristicAudioPlan } from "./heuristic-audio-generation.js";

export type AudioFailureClass =
  | "character_drift"
  | "environment_drift"
  | "framing_failure"
  | "low_emotional_clarity"
  | "motion_mismatch";

export type AudioProviderRequest = {
  outputRoot: string;
  projectId: string;
  scene: Scene;
  narration: string;
  dialogue: string[];
  sourceLanguage: string;
  targetLanguage: string;
  estimatedDurationSec: number;
  attempt: number;
  variant: "primary" | "fallback";
  voiceMap: Record<string, unknown>;
};

export async function generateSceneAudioMix(req: AudioProviderRequest) {
  return generateHeuristicAudioPlan({
    outputRoot: req.outputRoot,
    projectId: req.projectId,
    sceneId: req.scene.id,
    narration: req.narration,
    dialogue: req.dialogue,
    sourceLanguage: req.sourceLanguage,
    targetLanguage: req.targetLanguage,
    estimatedDurationSec: req.estimatedDurationSec,
    attempt: req.attempt,
    variant: req.variant,
    voiceMap: req.voiceMap,
  });
}
