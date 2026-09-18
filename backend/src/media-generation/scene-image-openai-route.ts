import { serverEnv } from "../config/env.js";
import { MediaFailureCode, MediaGenerationError } from "./media-generation-errors.js";

export type SceneImageOpenAiRoutePlan = {
  route: "generations" | "edits";
  /** Model string used for cache keys and metadata (DALL·E 3 vs GPT Image). */
  effectiveModel: string;
};

/**
 * Phase 13.1 — choose text-only generations vs image-conditioned edits (GPT Image family).
 * @throws MediaGenerationError when conditioned mode is required but no portraits resolve.
 */
export function resolveSceneImageOpenAiRoute(input: {
  provider: string;
  resolvedPortraitCount: number;
}): SceneImageOpenAiRoutePlan | null {
  if (input.provider !== "openai") return null;

  const mode = serverEnv.SCENE_IMAGE_REFERENCE_MODE;
  const genModel = serverEnv.OPENAI_IMAGE_MODEL?.trim() || "dall-e-3";
  const condModel = serverEnv.OPENAI_IMAGE_CONDITIONED_MODEL?.trim() || "gpt-image-1";

  if (mode === "conditioned") {
    if (input.resolvedPortraitCount === 0) {
      throw new MediaGenerationError(
        "SCENE_IMAGE_REFERENCE_MODE=conditioned requires at least one resolved character_portrait (Phase 13.1 image-conditioned path)",
        MediaFailureCode.PROVIDER_CONFIGURATION,
      );
    }
    return { route: "edits", effectiveModel: condModel };
  }

  if (mode === "auto") {
    if (input.resolvedPortraitCount > 0) {
      return { route: "edits", effectiveModel: condModel };
    }
    return { route: "generations", effectiveModel: genModel };
  }

  return { route: "generations", effectiveModel: genModel };
}
