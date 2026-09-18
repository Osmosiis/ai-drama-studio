import { serverEnv } from "../config/env.js";
import { MediaFailureCode, MediaGenerationError } from "../media-generation/media-generation-errors.js";
import { resolveSceneImageOpenAiRoute } from "../media-generation/scene-image-openai-route.js";
import type { SceneImageOpenAiRoutePlan } from "../media-generation/scene-image-openai-route.js";
import { HeuristicImageGenerationAdapter } from "../media-generation/adapters/heuristic-image-generation-adapter.js";
import { OpenAiImageGenerationAdapter } from "../media-generation/adapters/openai-image-generation-adapter.js";
import {
  IMAGE_GENERATION_CAPABILITY,
  ImageProviderError,
  type ImageGenerationProvider,
  type ImageGenerationRequest,
  type ImageGenerationResult,
  type ImageProviderIdentity,
  type ImageProviderMetadata,
} from "./image-generation.js";

export type ImageProviderResolution = {
  provider: ImageGenerationProvider;
  identity: ImageProviderIdentity;
  imageRoute: string | null;
  /** Compatibility value for the existing media-stage result contract. */
  legacySource: "heuristic" | "openai";
};

export type ImageGenerationRegistryOverrides = {
  configuredProvider?: "auto" | "heuristic" | "openai";
  imageMode?: "strict" | "fallback";
  nodeEnv?: string;
  openAiApiKey?: string;
  routeResolver?: typeof resolveSceneImageOpenAiRoute;
  heuristicFactory?: () => ImageGenerationProvider;
  openAiFactory?: (route: SceneImageOpenAiRoutePlan) => ImageGenerationProvider;
};

class FallbackImageGenerationProvider implements ImageGenerationProvider {
  readonly metadata: ImageProviderMetadata;

  constructor(
    private readonly primary: ImageGenerationProvider,
    private readonly fallback: ImageGenerationProvider,
  ) {
    this.metadata = primary.metadata;
  }

  validateConfiguration(): void {
    this.primary.validateConfiguration();
    this.fallback.validateConfiguration();
  }

  async generate(request: ImageGenerationRequest): Promise<ImageGenerationResult> {
    try {
      return await this.primary.generate(request);
    } catch (error) {
      if (error instanceof ImageProviderError && !error.retryable) throw error;
      return this.fallback.generate(request);
    }
  }
}

/**
 * Compatibility resolver for the existing SCENE_IMAGE_PROVIDER environment variable.
 * Project/scene overrides can be added here without changing stage code.
 */
export function resolveImageGenerationProvider(
  resolvedPortraitCount = 0,
  overrides: ImageGenerationRegistryOverrides = {},
): ImageProviderResolution {
  const configured = overrides.configuredProvider ?? serverEnv.SCENE_IMAGE_PROVIDER;
  const imageMode = overrides.imageMode ?? serverEnv.SCENE_IMAGE_MODE;
  const nodeEnv = overrides.nodeEnv ?? serverEnv.NODE_ENV;
  const hasKey = Boolean((overrides.openAiApiKey ?? serverEnv.OPENAI_API_KEY)?.trim());
  const heuristicFactory = overrides.heuristicFactory ?? (() => new HeuristicImageGenerationAdapter());
  const routeResolver = overrides.routeResolver ?? resolveSceneImageOpenAiRoute;
  const openAiFactory =
    overrides.openAiFactory ?? ((route) => new OpenAiImageGenerationAdapter(route));

  if (configured === "heuristic") {
    const provider = heuristicFactory();
    return {
      provider,
      identity: provider.metadata.identity,
      imageRoute: null,
      legacySource: "heuristic",
    };
  }

  if (configured === "openai" || (configured === "auto" && hasKey)) {
    const route = routeResolver({
      provider: "openai",
      resolvedPortraitCount,
    });
    if (!route) {
      throw new MediaGenerationError(
        "Configured image provider did not produce an image route",
        MediaFailureCode.PROVIDER_CONFIGURATION,
      );
    }
    const primary = openAiFactory(route);
    const provider =
      imageMode === "fallback" && nodeEnv !== "production"
        ? new FallbackImageGenerationProvider(primary, heuristicFactory())
        : primary;
    return {
      provider,
      identity: primary.metadata.identity,
      imageRoute: route.route,
      legacySource: "openai",
    };
  }

  if (configured === "auto" && imageMode === "fallback" && nodeEnv !== "production") {
    const provider = heuristicFactory();
    return {
      provider,
      identity: provider.metadata.identity,
      imageRoute: null,
      legacySource: "heuristic",
    };
  }

  throw new MediaGenerationError(
    configured === "openai"
      ? "OPENAI_API_KEY is required when SCENE_IMAGE_PROVIDER=openai"
      : "OPENAI_API_KEY is required for SCENE_IMAGE_PROVIDER=auto (strict/production), or set SCENE_IMAGE_PROVIDER=heuristic for SVG placeholders",
    MediaFailureCode.PROVIDER_CONFIGURATION,
  );
}

export function imageProviderIdentity(
  resolution: ImageProviderResolution,
): ImageProviderIdentity {
  return {
    ...resolution.identity,
    capability: IMAGE_GENERATION_CAPABILITY,
  };
}