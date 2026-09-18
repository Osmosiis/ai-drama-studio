import { assetRootAbsolutePath } from "../config/env.js";
import { resolveVideoGenerationProvider, videoProviderConfiguredForStrictRun } from "../providers/video-generation-registry.js";
import type {
  VideoGenerationRequest,
  VideoGenerationResult,
  VideoGenerationProvider,
} from "../providers/video-generation.js";
import type { PerformancePlan } from "./performance-shot-spec.js";

export type PerformanceVideoProviderRequest = {
  projectId: string;
  sceneId: string;
  attempt: number;
  plan: PerformancePlan;
  runId?: string;
  provider?: VideoGenerationProvider;
  variant?: "primary" | "fallback";
};

export type PerformanceVideoProviderResult = VideoGenerationResult;

export function performanceRequestFromPlan(req: PerformanceVideoProviderRequest): VideoGenerationRequest {
  return {
    projectId: req.projectId,
    runId: req.runId,
    sceneId: req.sceneId,
    prompt: req.plan.performancePrompt,
    targetDurationSec: req.plan.targetDurationSec,
    profile: req.plan.clipSpecVersion,
    motionPlan: { actionBeats: req.plan.actionBeats, cameraBeat: req.plan.cameraBeat },
    cameraMovement: req.plan.cameraBeat,
    attempt: req.attempt,
    variant: req.variant ?? "primary",
    outputRoot: assetRootAbsolutePath(),
  };
}

export async function generatePerformanceVideoClip(
  req: PerformanceVideoProviderRequest,
): Promise<PerformanceVideoProviderResult> {
  const resolution = resolveVideoGenerationProvider({ provider: req.provider });
  return resolution.provider.generate(performanceRequestFromPlan(req));
}

export { videoProviderConfiguredForStrictRun as performanceProviderConfiguredForStrictRun };