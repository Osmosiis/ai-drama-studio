import { assetRootAbsolutePath, serverEnv } from "../config/env.js";
import { generateOpenAiPerformanceVideoFile } from "./openai-video-generation.js";
import {
  VIDEO_GENERATION_CAPABILITY,
  VideoProviderError,
  type VideoGenerationProvider,
  type VideoGenerationRequest,
  type VideoGenerationResult,
} from "../providers/video-generation.js";
import { stableHash } from "../lib/cache-key.js";

export class OpenAiVideoGenerationAdapter implements VideoGenerationProvider {
  readonly metadata = {
    identity: {
      capability: VIDEO_GENERATION_CAPABILITY,
      provider: "openai",
      model: serverEnv.OPENAI_VIDEO_MODEL?.trim() || "sora-2",
      configurationFingerprint: stableHash({
        apiUrl: serverEnv.OPENAI_VIDEO_API_URL,
        statusUrl: serverEnv.OPENAI_VIDEO_STATUS_API_URL,
        pollIntervalMs: serverEnv.OPENAI_VIDEO_POLL_INTERVAL_MS,
        timeoutMs: serverEnv.OPENAI_VIDEO_TIMEOUT_MS,
      }),
    },
    supports: {
      textToVideo: true, imageToVideo: false, referenceImages: false, audioGeneration: false,
      seed: false, motionControls: false, asynchronousJobs: true, polling: true, webhooks: false,
    },
  } as const;
  validateConfiguration(): void {
    if (!serverEnv.OPENAI_API_KEY?.trim()) {
      throw new VideoProviderError("OPENAI_API_KEY required for PERFORMANCE_VIDEO_PROVIDER=openai", "configuration_error", { retryable: false, provider: "openai" });
    }
  }
  async generate(request: VideoGenerationRequest): Promise<VideoGenerationResult> {
    this.validateConfiguration();
    try {
      const out = await generateOpenAiPerformanceVideoFile({
        projectId: request.projectId,
        sceneId: request.sceneId,
        attempt: request.attempt,
        outputRoot: request.outputRoot || assetRootAbsolutePath(),
        prompt: request.prompt,
        model: this.metadata.identity.model,
        apiKey: serverEnv.OPENAI_API_KEY!.trim(),
        apiUrl: serverEnv.OPENAI_VIDEO_API_URL,
        statusUrl: serverEnv.OPENAI_VIDEO_STATUS_API_URL,
        pollIntervalMs: serverEnv.OPENAI_VIDEO_POLL_INTERVAL_MS,
        timeoutMs: serverEnv.OPENAI_VIDEO_TIMEOUT_MS,
      });
      return {
        ...out,
        format: "mp4",
        provider: "openai",
        model: this.metadata.identity.model,
        configurationFingerprint: this.metadata.identity.configurationFingerprint,
        providerJobId: out.providerJobId,
        jobStatus: out.jobStatus ?? "succeeded",
        warnings: [],
        provenance: { capability: VIDEO_GENERATION_CAPABILITY, actualProducer: "openai" },
      };
    } catch (error) {
      if (error instanceof VideoProviderError) throw error;
      throw new VideoProviderError(error instanceof Error ? error.message : String(error), "retryable_generation_failure", { provider: "openai", cause: error });
    }
  }
}