import { assetRootAbsolutePath, serverEnv } from "../config/env.js";
import { generateOpenAiPerformanceVideoFile } from "./openai-video-generation.js";
import { PerformanceVideoError, PerformanceVideoFailureCode } from "./performance-video-errors.js";
import type { PerformancePlan } from "./performance-shot-spec.js";

export type PerformanceVideoProviderRequest = {
  projectId: string;
  sceneId: string;
  attempt: number;
  plan: PerformancePlan;
};

export type PerformanceVideoProviderResult = {
  uri: string;
  absolutePath: string;
  bytes: number;
  generationModel: string;
  provider: string;
};

/**
 * Single entry for Phase 14 performance clip generation.
 */
export async function generatePerformanceVideoClip(
  req: PerformanceVideoProviderRequest,
): Promise<PerformanceVideoProviderResult> {
  const provider = serverEnv.PERFORMANCE_VIDEO_PROVIDER;
  if (provider === "off") {
    throw new PerformanceVideoError(
      "PERFORMANCE_VIDEO_PROVIDER=off cannot generate performance clips",
      PerformanceVideoFailureCode.PROVIDER_OFF,
    );
  }
  if (provider === "stub") {
    throw new PerformanceVideoError(
      "PERFORMANCE_VIDEO_PROVIDER=stub is a placeholder; configure openai or wait for a supported video API",
      PerformanceVideoFailureCode.PROVIDER_STUB,
    );
  }
  if (provider !== "openai") {
    throw new PerformanceVideoError(
      `Unknown PERFORMANCE_VIDEO_PROVIDER: ${provider}`,
      PerformanceVideoFailureCode.PROVIDER_CONFIGURATION,
    );
  }

  const key = serverEnv.OPENAI_API_KEY?.trim();
  if (!key) {
    throw new PerformanceVideoError(
      "OPENAI_API_KEY required for PERFORMANCE_VIDEO_PROVIDER=openai",
      PerformanceVideoFailureCode.PROVIDER_CONFIGURATION,
    );
  }

  const model = serverEnv.OPENAI_VIDEO_MODEL?.trim() || "sora-2";
  const outputRoot = assetRootAbsolutePath();

  try {
    const out = await generateOpenAiPerformanceVideoFile({
      projectId: req.projectId,
      sceneId: req.sceneId,
      attempt: req.attempt,
      outputRoot,
      prompt: req.plan.performancePrompt,
      model,
      apiKey: key,
      apiUrl: serverEnv.OPENAI_VIDEO_API_URL,
      statusUrl: serverEnv.OPENAI_VIDEO_STATUS_API_URL,
      pollIntervalMs: serverEnv.OPENAI_VIDEO_POLL_INTERVAL_MS,
      timeoutMs: serverEnv.OPENAI_VIDEO_TIMEOUT_MS,
    });
    return { ...out, provider: "openai" };
  } catch (e) {
    if (e instanceof PerformanceVideoError) throw e;
    const msg = e instanceof Error ? e.message : String(e);
    throw new PerformanceVideoError(msg, PerformanceVideoFailureCode.PROVIDER_REQUEST);
  }
}

export function performanceProviderConfiguredForStrictRun(): boolean {
  if (serverEnv.PERFORMANCE_VIDEO_PROVIDER === "off") return false;
  if (serverEnv.PERFORMANCE_VIDEO_PROVIDER === "stub") return false;
  if (serverEnv.PERFORMANCE_VIDEO_PROVIDER === "openai") {
    return !!serverEnv.OPENAI_API_KEY?.trim();
  }
  return false;
}
