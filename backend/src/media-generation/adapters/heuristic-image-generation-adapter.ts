import { generateHeuristicSceneStill } from "../heuristic-media-generation.js";
import {
  IMAGE_GENERATION_CAPABILITY,
  ImageProviderError,
  type ImageGenerationProvider,
  type ImageGenerationRequest,
  type ImageGenerationResult,
  type ImageProviderMetadata,
} from "../../providers/image-generation.js";

export class HeuristicImageGenerationAdapter implements ImageGenerationProvider {
  readonly metadata: ImageProviderMetadata = {
    identity: {
      capability: IMAGE_GENERATION_CAPABILITY,
      provider: "heuristic",
      model: "heuristic-svg-v1",
    },
    supports: {
      conditionedReferences: false,
      asynchronousJobs: false,
      costMetadata: false,
    },
  };

  validateConfiguration(): void {}

  async generate(request: ImageGenerationRequest): Promise<ImageGenerationResult> {
    try {
      const out = await generateHeuristicSceneStill({
        projectId: request.projectId,
        sceneId: request.scene.id,
        prompt: request.prompt,
        motionPlan: (request.scene.motionPlan ?? null) as Record<string, unknown> | null,
        outputRoot: request.outputRoot,
        attempt: request.attempt,
        variant: request.variant,
      });
      return {
        ...out,
        provider: this.metadata.identity.provider,
        model: this.metadata.identity.model,
        configurationFingerprint: this.metadata.identity.configurationFingerprint,
        validationPolicy: "standard",
        compatibilityMetadata: {
          sceneImageReferenceMode: null,
          openAiImageRoute: null,
          referenceImageCountForApi: 0,
          imageApiRoute: undefined,
        },
      };
    } catch (cause) {
      throw new ImageProviderError("Heuristic image generation failed", "retryable_generation_failure", {
        provider: this.metadata.identity.provider,
        cause,
      });
    }
  }
}