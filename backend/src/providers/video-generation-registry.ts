import { stableHash } from "../lib/cache-key.js";
import { serverEnv } from "../config/env.js";
import { OpenAiVideoGenerationAdapter } from "../performance-video/openai-video-generation-adapter.js";
import { RunwayVideoGenerationAdapter } from "../performance-video/runway-video-generation-adapter.js";
import {
  VIDEO_GENERATION_CAPABILITY,
  VideoProviderError,
  type VideoGenerationOutcome,
  type VideoGenerationProvider,
  type VideoGenerationRequest,
  type VideoProviderIdentity,
  type VideoProviderMetadata,
} from "./video-generation.js";

export type VideoGenerationProviderFactory = (context: {
  provider: string;
  model?: string;
}) => VideoGenerationProvider;

export type LegacyVideoCacheInput = {
  sceneId: string;
  performanceConfigVersion: string;
  performancePlanHash: string;
  characterReferenceFingerprint: string;
  targetLanguage: string;
  outputPipeline: string;
  continuityHash: string;
};

export type LegacyVideoCacheEligibility = {
  provider: string;
  model: string;
  buildCacheKey: (input: LegacyVideoCacheInput) => string;
};

export type VideoProviderResolution = {
  provider: VideoGenerationProvider;
  identity: VideoProviderIdentity;
  routeFingerprint: string;
  legacyVideoCache?: LegacyVideoCacheEligibility;
};

export function buildVideoRouteFingerprint(
  primary: VideoProviderIdentity,
  fallback?: VideoProviderIdentity,
): string {
  return stableHash(
    fallback
      ? { capability: VIDEO_GENERATION_CAPABILITY, primary, fallback }
      : { capability: VIDEO_GENERATION_CAPABILITY, primary },
  );
}

class CompatibilityUnavailableProvider implements VideoGenerationProvider {
  readonly metadata: VideoProviderMetadata;

  constructor(private readonly mode: string, model = mode) {
    this.metadata = {
      identity: {
        capability: VIDEO_GENERATION_CAPABILITY,
        provider: mode,
        model,
        configurationFingerprint: stableHash({ mode }),
      },
      supports: {
        textToVideo: false,
        imageToVideo: false,
        referenceImages: false,
        audioGeneration: false,
        seed: false,
        motionControls: false,
        asynchronousJobs: false,
        polling: false,
        webhooks: false,
      },
    };
  }

  validateConfiguration(): void {
    throw new VideoProviderError(
      this.mode === "off"
        ? "Performance video provider is disabled"
        : this.mode === "stub"
          ? "Performance video stub is not a generator"
          : `Unknown performance video provider: ${this.mode}`,
      this.mode === "stub" ? "non_retryable_generation_failure" : "configuration_error",
      {
        retryable: false,
        provider: this.mode,
        providerCode:
          this.mode === "off"
            ? "PROVIDER_OFF"
            : this.mode === "stub"
              ? "PROVIDER_STUB"
              : "PROVIDER_CONFIGURATION",
      },
    );
  }

  async generate(_request: VideoGenerationRequest): Promise<VideoGenerationOutcome> {
    this.validateConfiguration();
    throw new VideoProviderError(
      `Unavailable video provider: ${this.mode}`,
      "configuration_error",
      { retryable: false, provider: this.mode },
    );
  }
}

export type VideoFallbackOptions = {
  deferFallbackUntilFallbackVariant?: boolean;
};

class FallbackVideoGenerationProvider implements VideoGenerationProvider {
  readonly metadata: VideoProviderMetadata;
  readonly routeFingerprint: string;

  constructor(
    private readonly primary: VideoGenerationProvider,
    private readonly fallback: VideoGenerationProvider,
    private readonly options: VideoFallbackOptions = {},
  ) {
    this.routeFingerprint = buildVideoRouteFingerprint(
      primary.metadata.identity,
      fallback.metadata.identity,
    );
    this.metadata = {
      ...primary.metadata,
      identity: {
        ...primary.metadata.identity,
        configurationFingerprint: this.routeFingerprint,
      },
    };
  }

  validateConfiguration(): void {
    this.primary.validateConfiguration();
    this.fallback.validateConfiguration();
  }

  async generate(request: VideoGenerationRequest): Promise<VideoGenerationOutcome> {
    try {
      return await this.primary.generate(request);
    } catch (error) {
      if (error instanceof VideoProviderError && !error.retryable) throw error;
      if (this.options.deferFallbackUntilFallbackVariant && request.variant === "primary") {
        throw error;
      }
      const fallbackRequest: VideoGenerationRequest = {
        ...request,
        variant: "fallback",
      };
      const out = await this.fallback.generate(fallbackRequest);
      return {
        ...out,
        provenance: {
          ...out.provenance,
          actualProducer: out.provider,
          routing: {
            route: "fallback",
            variant: "fallback",
            routeFingerprint: this.routeFingerprint,
            primaryProvider: this.primary.metadata.identity.provider,
            primaryModel: this.primary.metadata.identity.model,
            primaryFailure:
              error instanceof VideoProviderError
                ? {
                    code: error.code,
                    retryable: error.retryable,
                    provider: error.provider ?? this.primary.metadata.identity.provider,
                    providerCode: error.providerCode ?? null,
                    message: error.message,
                  }
                : {
                    code: "unknown",
                    retryable: true,
                    provider: this.primary.metadata.identity.provider,
                    providerCode: null,
                    message: error instanceof Error ? error.message : String(error),
                  },
          },
        },
      };
    }
  }
}

const builtInFactories = new Map<string, VideoGenerationProviderFactory>([
  ["openai", ({ model }) => new OpenAiVideoGenerationAdapter({ model })],
  ["runway", ({ model }) => new RunwayVideoGenerationAdapter({ model })],
  ["off", () => new CompatibilityUnavailableProvider("off")],
  ["stub", () => new CompatibilityUnavailableProvider("stub")],
]);

const registeredFactories = new Map<string, VideoGenerationProviderFactory>();

export function registerVideoGenerationProvider(
  name: string,
  factory: VideoGenerationProviderFactory,
): () => void {
  const normalized = name.trim().toLowerCase();
  if (!normalized) throw new Error("Video provider name is required");
  registeredFactories.set(normalized, factory);
  return () => {
    registeredFactories.delete(normalized);
  };
}

function getRegisteredFactory(name: string): VideoGenerationProviderFactory | undefined {
  return registeredFactories.get(name) ?? builtInFactories.get(name);
}

function buildHistoricalOpenAiLegacyCache(model: string): LegacyVideoCacheEligibility | undefined {
  const hasCustomConfig =
    Boolean(serverEnv.OPENAI_VIDEO_API_URL?.trim()) ||
    Boolean(serverEnv.OPENAI_VIDEO_STATUS_API_URL?.trim()) ||
    serverEnv.OPENAI_VIDEO_POLL_INTERVAL_MS !== 3000 ||
    serverEnv.OPENAI_VIDEO_TIMEOUT_MS !== 180000;
  if (hasCustomConfig) return undefined;

  return {
    provider: "openai",
    model,
    buildCacheKey: (input) =>
      stableHash({
        stageName: "performance_generation",
        sceneId: input.sceneId,
        provider: "openai",
        model,
        performanceConfigVersion: input.performanceConfigVersion,
        performancePlanHash: input.performancePlanHash,
        characterReferenceFingerprint: input.characterReferenceFingerprint,
        targetLanguage: input.targetLanguage,
        outputPipeline: input.outputPipeline,
        continuityHash: input.continuityHash,
      }),
  };
}

export type ResolveVideoProviderOverrides = {
  configuredProvider?: string;
  projectProviderOverride?: string;
  sceneProviderOverride?: string;
  model?: string;
  provider?: VideoGenerationProvider;
  fallback?: VideoGenerationProvider;
  deferFallbackUntilFallbackVariant?: boolean;
  legacyVideoCache?: LegacyVideoCacheEligibility;
};

export function resolveVideoGenerationProvider(
  overrides: ResolveVideoProviderOverrides = {},
): VideoProviderResolution {
  const selectedName = (
    overrides.sceneProviderOverride ??
    overrides.projectProviderOverride ??
    overrides.configuredProvider ??
    process.env.PERFORMANCE_VIDEO_PROVIDER ??
    serverEnv.PERFORMANCE_VIDEO_PROVIDER
  )
    .trim()
    .toLowerCase();

  const usedCustomOverride = Boolean(
    overrides.provider || overrides.sceneProviderOverride || overrides.projectProviderOverride,
  );

  const primary: VideoGenerationProvider =
    overrides.provider ??
    (() => {
      const factory = getRegisteredFactory(selectedName);
      if (!factory) return new CompatibilityUnavailableProvider(selectedName);
      return factory({ provider: selectedName, model: overrides.model });
    })();

  const provider = overrides.fallback
    ? new FallbackVideoGenerationProvider(primary, overrides.fallback, {
        deferFallbackUntilFallbackVariant: overrides.deferFallbackUntilFallbackVariant,
      })
    : primary;

  const routeFingerprint = buildVideoRouteFingerprint(
    primary.metadata.identity,
    overrides.fallback?.metadata.identity,
  );

  const legacyVideoCache =
    overrides.legacyVideoCache ??
    (!usedCustomOverride &&
    !overrides.fallback &&
    selectedName === "openai" &&
    !registeredFactories.has("openai") &&
    primary.metadata.identity.provider === "openai"
      ? buildHistoricalOpenAiLegacyCache(primary.metadata.identity.model)
      : undefined);

  return {
    provider,
    identity: {
      ...provider.metadata.identity,
      capability: VIDEO_GENERATION_CAPABILITY,
    },
    routeFingerprint,
    ...(legacyVideoCache ? { legacyVideoCache } : {}),
  };
}

export function videoProviderConfiguredForStrictRun(
  resolutionOrOverrides?: VideoProviderResolution | ResolveVideoProviderOverrides,
): boolean {
  const resolution =
    resolutionOrOverrides && "provider" in resolutionOrOverrides && "routeFingerprint" in resolutionOrOverrides
      ? (resolutionOrOverrides as VideoProviderResolution)
      : resolveVideoGenerationProvider(resolutionOrOverrides as ResolveVideoProviderOverrides | undefined);

  const { supports } = resolution.provider.metadata;
  if (!supports.textToVideo && !supports.imageToVideo) return false;
  try {
    resolution.provider.validateConfiguration();
    return true;
  } catch {
    return false;
  }
}

export function withVideoGenerationFallback(
  primary: VideoGenerationProvider,
  fallback: VideoGenerationProvider,
  options: VideoFallbackOptions = {},
): VideoGenerationProvider {
  return new FallbackVideoGenerationProvider(primary, fallback, options);
}
