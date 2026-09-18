import type { Scene } from "@prisma/client";
import { serverEnv } from "../config/env.js";
import type { ContinuityForImage } from "./character-reference-builder.js";
import type { CharacterReferenceResolveResult } from "./character-reference-resolve.js";
import { generateHeuristicSceneStill } from "./heuristic-media-generation.js";
import { buildImagePromptFromScene } from "./image-prompt-normalizer.js";
import { MediaFailureCode, MediaGenerationError } from "./media-generation-errors.js";
import { generateOpenAiSceneImage } from "./openai-image-generation.js";
import type { SceneImageOpenAiRoutePlan } from "./scene-image-openai-route.js";

export type FailureClass =
  | "character_drift"
  | "environment_drift"
  | "framing_failure"
  | "low_emotional_clarity"
  | "motion_mismatch"
  | "provider_configuration_failure"
  | "provider_request_failure"
  | "provider_response_validation_failure";

export type ProviderRequest = {
  projectId: string;
  scene: Scene;
  prompt: string;
  variant: "primary" | "fallback";
  attempt: number;
  outputRoot: string;
  /** Character bible + locations + tone for image prompts */
  continuity?: ContinuityForImage;
  /** Phase 13 — resolved character_portrait refs (text anchors; DALL·E 3 generations API is prompt-only). */
  characterReferenceContext?: Pick<CharacterReferenceResolveResult, "fingerprint" | "portraits">;
  /** Phase 13.1 — when set, selects `/v1/images/edits` vs generations. */
  openAiRoutePlan?: SceneImageOpenAiRoutePlan | null;
  /** Local files for GPT Image edits (only when route is `edits`). */
  referenceImageAbsolutePaths?: string[];
};

export type ProviderResult = {
  uri: string;
  width: number;
  height: number;
  format: "svg" | "png" | "webp";
  bytes: number;
  generationSource: "heuristic" | "openai";
  generationModel: string;
  /** Phase 13.1 — OpenAI Images API path used for this asset. */
  imageApiRoute?: "generations" | "edits";
};

function isProduction(): boolean {
  return serverEnv.NODE_ENV === "production";
}

/**
 * When true, OpenAI (or auto without key) may fall back to heuristic SVG after failure — **non-production only**.
 * Production never uses this for provider/API outcomes.
 */
export function allowHeuristicFallbackAfterProviderFailure(): boolean {
  return serverEnv.SCENE_IMAGE_MODE === "fallback" && !isProduction();
}

/**
 * Resolve which generator identity is used for cache keys and orchestration.
 * @throws MediaGenerationError when real-image mode is requested but configuration is invalid (strict / production rules).
 */
export function getSceneVisualProviderIdentity(): { provider: string; model: string } {
  const mode = serverEnv.SCENE_IMAGE_PROVIDER ?? "auto";
  const hasKey = !!serverEnv.OPENAI_API_KEY?.trim();
  const model = serverEnv.OPENAI_IMAGE_MODEL?.trim() || "dall-e-3";

  if (mode === "heuristic") {
    return { provider: "heuristic", model: "heuristic-svg-v1" };
  }

  if (mode === "openai") {
    if (!hasKey) {
      throw new MediaGenerationError(
        "OPENAI_API_KEY is required when SCENE_IMAGE_PROVIDER=openai",
        MediaFailureCode.PROVIDER_CONFIGURATION,
      );
    }
    return { provider: "openai", model };
  }

  if (mode === "auto") {
    if (hasKey) {
      return { provider: "openai", model };
    }
    if (allowHeuristicFallbackAfterProviderFailure()) {
      return { provider: "heuristic", model: "heuristic-svg-v1" };
    }
    throw new MediaGenerationError(
      "OPENAI_API_KEY is required for SCENE_IMAGE_PROVIDER=auto (strict/production), or set SCENE_IMAGE_PROVIDER=heuristic for SVG placeholders",
      MediaFailureCode.PROVIDER_CONFIGURATION,
    );
  }

  throw new MediaGenerationError(
    `Invalid SCENE_IMAGE_PROVIDER: ${String(mode)}`,
    MediaFailureCode.PROVIDER_CONFIGURATION,
  );
}

export async function generateSceneVisual(req: ProviderRequest): Promise<ProviderResult> {
  const identity = getSceneVisualProviderIdentity();
  const motionPlan = (req.scene.motionPlan ?? null) as Record<string, unknown> | null;

  if (identity.provider === "heuristic") {
    const h = await generateHeuristicSceneStill({
      projectId: req.projectId,
      sceneId: req.scene.id,
      prompt: req.prompt,
      motionPlan,
      outputRoot: req.outputRoot,
      attempt: req.attempt,
      variant: req.variant,
    });
    return {
      uri: h.uri,
      width: h.width,
      height: h.height,
      format: h.format,
      bytes: h.bytes,
      generationSource: h.generationSource,
      generationModel: h.generationModel,
    };
  }

  const continuity: ContinuityForImage =
    req.continuity ?? {
      blueprintTone: null,
      characters: [],
      locations: [],
    };
  const portraitNames =
    req.characterReferenceContext?.portraits.map((p) => ({ name: p.name, role: p.role })) ?? [];
  const imagePrompt = buildImagePromptFromScene(req.scene, continuity, req.prompt, {
    portraitNames: portraitNames.length ? portraitNames : undefined,
  });

  try {
    const plan = req.openAiRoutePlan;
    const route = plan?.route ?? "generations";
    const refPaths =
      route === "edits" ? (req.referenceImageAbsolutePaths ?? []) : undefined;
    const out = await generateOpenAiSceneImage({
      projectId: req.projectId,
      sceneId: req.scene.id,
      prompt: imagePrompt,
      outputRoot: req.outputRoot,
      attempt: req.attempt,
      variant: req.variant,
      route,
      referenceImageAbsolutePaths: refPaths,
      effectiveModel: plan?.effectiveModel,
    });
    return {
      uri: out.uri,
      width: out.width,
      height: out.height,
      format: out.format,
      bytes: out.bytes,
      generationSource: out.generationSource,
      generationModel: out.generationModel,
      imageApiRoute: out.imageApiRoute,
    };
  } catch (e) {
    if (allowHeuristicFallbackAfterProviderFailure()) {
      const h = await generateHeuristicSceneStill({
        projectId: req.projectId,
        sceneId: req.scene.id,
        prompt: req.prompt,
        motionPlan,
        outputRoot: req.outputRoot,
        attempt: req.attempt,
        variant: req.variant,
      });
      return {
        uri: h.uri,
        width: h.width,
        height: h.height,
        format: h.format,
        bytes: h.bytes,
        generationSource: h.generationSource,
        generationModel: h.generationModel,
      };
    }
    if (e instanceof MediaGenerationError) {
      throw e;
    }
    const msg = e instanceof Error ? e.message : String(e);
    throw new MediaGenerationError(msg, MediaFailureCode.PROVIDER_REQUEST, { cause: e });
  }
}
