import { stableHash } from "../lib/cache-key.js";
import { serverEnv } from "../config/env.js";
import { OpenAiVideoGenerationAdapter } from "../performance-video/openai-video-generation-adapter.js";
import {
  VIDEO_GENERATION_CAPABILITY,
  VideoProviderError,
  type VideoGenerationProvider,
  type VideoGenerationRequest,
  type VideoGenerationResult,
} from "./video-generation.js";

class CompatibilityUnavailableProvider implements VideoGenerationProvider {
  constructor(private readonly mode: string, private readonly model: string) {}
  get metadata() {
    return {
    identity: { capability: VIDEO_GENERATION_CAPABILITY, provider: this.mode, model: this.model },
    supports: {
      textToVideo: false, imageToVideo: false, referenceImages: false, audioGeneration: false,
      seed: false, motionControls: false, asynchronousJobs: false, polling: false, webhooks: false,
    },
  } as const;
  }
  validateConfiguration(): void {}
  async generate(_request: VideoGenerationRequest): Promise<VideoGenerationResult> {
    throw new VideoProviderError(
      this.mode === "off"
        ? "Performance video provider is disabled"
        : this.mode === "stub"
          ? "Performance video stub is not a generator"
          : `Unknown performance video provider: ${this.mode}`,
      this.mode === "stub" ? "non_retryable_generation_failure" : "configuration_error",
      { retryable: false, provider: this.mode },
    );
  }
}

class FallbackVideoGenerationProvider implements VideoGenerationProvider {
  readonly metadata;
  constructor(private readonly primary: VideoGenerationProvider, private readonly fallback: VideoGenerationProvider) {
    this.metadata = {
      ...primary.metadata,
      identity: {
        ...primary.metadata.identity,
        configurationFingerprint: stableHash({ primary: primary.metadata.identity, fallback: fallback.metadata.identity }),
      },
    };
  }
  validateConfiguration(): void { this.primary.validateConfiguration(); this.fallback.validateConfiguration(); }
  async generate(request: VideoGenerationRequest): Promise<VideoGenerationResult> {
    try { return await this.primary.generate(request); }
    catch (error) {
      if (error instanceof VideoProviderError && !error.retryable) throw error;
      const out = await this.fallback.generate(request);
      return {
        ...out,
        provenance: {
          ...out.provenance,
          routing: {
            route: "fallback",
            routeFingerprint: stableHash({
              primary: this.primary.metadata.identity,
              fallback: this.fallback.metadata.identity,
            }),
            primaryProvider: this.primary.metadata.identity.provider,
            primaryFailure: {
              code: error instanceof VideoProviderError ? error.code : "unknown",
              retryable: !(error instanceof VideoProviderError) || error.retryable,
              message: error instanceof Error ? error.message : String(error),
            },
          },
        },
      };
    }
  }
}

export type VideoProviderResolution = {
  provider: VideoGenerationProvider;
  identity: VideoGenerationProvider["metadata"]["identity"];
};

export function resolveVideoGenerationProvider(overrides: {
  provider?: VideoGenerationProvider;
  fallback?: VideoGenerationProvider;
} = {}): VideoProviderResolution {
  const primary = overrides.provider ?? (() => {
    const configured = serverEnv.PERFORMANCE_VIDEO_PROVIDER;
    if (configured === "off" || configured === "stub") {
      return new CompatibilityUnavailableProvider(configured, configured);
    }
    if (configured !== "openai") return new CompatibilityUnavailableProvider(configured, configured);
    return new OpenAiVideoGenerationAdapter();
  })();
  const provider = overrides.fallback ? new FallbackVideoGenerationProvider(primary, overrides.fallback) : primary;
  return { provider, identity: { ...provider.metadata.identity, capability: VIDEO_GENERATION_CAPABILITY } };
}

export function videoProviderConfiguredForStrictRun(): boolean {
  return serverEnv.PERFORMANCE_VIDEO_PROVIDER === "openai" && !!serverEnv.OPENAI_API_KEY?.trim();
}

export function withVideoGenerationFallback(
  primary: VideoGenerationProvider,
  fallback: VideoGenerationProvider,
): VideoGenerationProvider {
  return new FallbackVideoGenerationProvider(primary, fallback);
}