import { buildImagePromptFromScene } from "../image-prompt-normalizer.js";
import { MediaFailureCode, MediaGenerationError } from "../media-generation-errors.js";
import { generateOpenAiSceneImage } from "../openai-image-generation.js";
import type { SceneImageOpenAiRoutePlan } from "../scene-image-openai-route.js";
import {
  IMAGE_GENERATION_CAPABILITY,
  ImageProviderError,
  normalizeImageProviderError,
  type ImageGenerationProvider,
  type ImageGenerationRequest,
  type ImageGenerationResult,
  type ImageProviderMetadata,
} from "../../providers/image-generation.js";
import { isPaidProviderGenerationEnabled, serverEnv } from "../../config/env.js";
import { stableHash } from "../../lib/cache-key.js";

type OpenAiImageAdapterDependencies = {
  generateImage?: typeof generateOpenAiSceneImage;
  apiKey?: () => string | undefined;
};

export class OpenAiImageGenerationAdapter implements ImageGenerationProvider {
  readonly metadata: ImageProviderMetadata;
  private readonly generateImage: typeof generateOpenAiSceneImage;
  private readonly apiKey: () => string | undefined;

  constructor(
    private readonly route: SceneImageOpenAiRoutePlan,
    dependencies: OpenAiImageAdapterDependencies = {},
  ) {
    this.generateImage = dependencies.generateImage ?? generateOpenAiSceneImage;
    this.apiKey = dependencies.apiKey ?? (() => serverEnv.OPENAI_API_KEY);
    this.metadata = {
      identity: {
        capability: IMAGE_GENERATION_CAPABILITY,
        provider: "openai",
        model: route.effectiveModel,
        configurationFingerprint: stableHash({
          route: route.route,
          size:
            route.route === "edits"
              ? serverEnv.OPENAI_IMAGE_EDITS_SIZE?.trim() || "1024x1536"
              : "1024x1792",
          quality:
            route.route === "edits"
              ? serverEnv.OPENAI_IMAGE_EDITS_QUALITY ?? null
              : "standard",
        }),
      },
      supports: {
        conditionedReferences: route.route === "edits",
        asynchronousJobs: false,
        costMetadata: false,
      },
    };
  }

  validateConfiguration(): void {
    if (!isPaidProviderGenerationEnabled()) {
      throw new ImageProviderError(
        "Paid provider calls are disabled until a concrete test and spend limit are authorized",
        "configuration_error",
        { provider: "openai", retryable: false },
      );
    }
    if (!this.apiKey()?.trim()) {
      throw new ImageProviderError("OPENAI_API_KEY not configured", "configuration_error", {
        provider: "openai",
        retryable: false,
      });
    }
  }

  async generate(request: ImageGenerationRequest): Promise<ImageGenerationResult> {
    this.validateConfiguration();
    const continuity = request.continuity ?? {
      blueprintTone: null,
      characters: [],
      locations: [],
    };
    const portraitNames =
      request.characterReferenceContext?.portraits.map((p) => ({ name: p.name, role: p.role })) ?? [];
    const prompt = buildImagePromptFromScene(request.scene, continuity, request.prompt, {
      portraitNames: portraitNames.length ? portraitNames : undefined,
    });
    try {
      const out = await this.generateImage({
        projectId: request.projectId,
        sceneId: request.scene.id,
        prompt,
        outputRoot: request.outputRoot,
        attempt: request.attempt,
        variant: request.variant,
        route: this.route.route,
        referenceImageAbsolutePaths:
          this.route.route === "edits" ? request.referenceImageAbsolutePaths : undefined,
        effectiveModel: this.route.effectiveModel,
      });
      return {
        ...out,
        provider: this.metadata.identity.provider,
        model: this.metadata.identity.model,
        configurationFingerprint: this.metadata.identity.configurationFingerprint,
        validationPolicy: "strict_raster",
        compatibilityMetadata: {
          sceneImageReferenceMode:
            this.route.route === "edits" ? serverEnv.SCENE_IMAGE_REFERENCE_MODE : null,
          openAiImageRoute: out.imageApiRoute,
          referenceImageCountForApi:
            this.route.route === "edits" ? request.referenceImageAbsolutePaths?.length ?? 0 : 0,
          imageApiRoute: out.imageApiRoute,
        },
      };
    } catch (cause) {
      if (cause instanceof MediaGenerationError) {
        if (cause.code === MediaFailureCode.PROVIDER_CONFIGURATION) {
          throw new ImageProviderError("Image provider configuration failed", "configuration_error", {
            provider: "openai",
            providerCode: cause.code,
            cause,
          });
        }
        if (cause.code === MediaFailureCode.PROVIDER_RESPONSE_VALIDATION) {
          throw new ImageProviderError(
            "Image provider response validation failed",
            "non_retryable_generation_failure",
            {
              provider: "openai",
              providerCode: cause.code,
              cause,
            },
          );
        }
        const normalized = normalizeImageProviderError(cause, "openai");
        throw new ImageProviderError(normalized.message, normalized.code, {
          provider: "openai",
          providerCode: cause.code,
          retryable: normalized.retryable,
          cause,
        });
      }
      throw normalizeImageProviderError(cause, "openai");
    }
  }
}