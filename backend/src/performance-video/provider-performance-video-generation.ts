import { assetRootAbsolutePath } from "../config/env.js";
import {
  resolveVideoGenerationProvider,
  videoProviderConfiguredForStrictRun,
} from "../providers/video-generation-registry.js";
import {
  isCompletedVideoResult,
  VideoProviderError,
  type VideoGenerationCompletedResult,
  type VideoGenerationProvider,
  type VideoGenerationRequest,
  type VideoReferenceAsset,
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
  aspectRatio?: string;
  shotType?: string;
  emotion?: string;
  referenceImageAssets?: VideoReferenceAsset[];
  continuity?: { characterIdentity?: string; locationIdentity?: string; fingerprint?: string };
  outputRoot?: string;
  startingImage?: VideoReferenceAsset;
  resumeProviderJobId?: string;
  onJobSubmitted?: (providerJobId: string) => Promise<void>;
};

export type PerformanceVideoProviderResult = VideoGenerationCompletedResult;

export function performanceRequestFromPlan(
  req: PerformanceVideoProviderRequest,
): VideoGenerationRequest {
  return {
    projectId: req.projectId,
    runId: req.runId,
    sceneId: req.sceneId,
    prompt: req.plan.performancePrompt,
    targetDurationSec: req.plan.targetDurationSec,
    aspectRatio: req.aspectRatio ?? "9:16",
    profile: req.plan.clipSpecVersion,
    // A scene-specific starting image replaces the character portraits as the video input.
    ...(req.startingImage
      ? { sourceImageAssets: [req.startingImage], requireImageToVideo: true }
      : {
          referenceImageAssets:
            req.referenceImageAssets && req.referenceImageAssets.length > 0
              ? req.referenceImageAssets
              : undefined,
        }),
    resumeProviderJobId: req.resumeProviderJobId,
    onJobSubmitted: req.onJobSubmitted,
    continuity: req.continuity,
    motionPlan: { actionBeats: req.plan.actionBeats, cameraBeat: req.plan.cameraBeat },
    cameraMovement: req.plan.cameraBeat,
    shotType: req.shotType,
    emotion: req.emotion,
    attempt: req.attempt,
    variant: req.variant ?? "primary",
    outputRoot: req.outputRoot ?? assetRootAbsolutePath(),
  };
}

export async function generatePerformanceVideoClip(
  req: PerformanceVideoProviderRequest,
): Promise<PerformanceVideoProviderResult> {
  const resolution = resolveVideoGenerationProvider({ provider: req.provider });
  const outcome = await resolution.provider.generate(performanceRequestFromPlan(req));
  if (!isCompletedVideoResult(outcome)) {
    throw new VideoProviderError(
      `Video provider "${outcome.provider}" returned pending job "${outcome.providerJobId}" (${outcome.jobStatus}) in synchronous pipeline`,
      "provider_job_failure",
      { retryable: false, provider: outcome.provider },
    );
  }
  return outcome;
}

export { videoProviderConfiguredForStrictRun as performanceProviderConfiguredForStrictRun };
