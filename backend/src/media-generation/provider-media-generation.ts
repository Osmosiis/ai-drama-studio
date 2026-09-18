/**
 * Compatibility facade for callers that used the pre-capability scene provider.
 * New stage code should resolve `image_generation` through the registry directly.
 */
import type { Scene } from "@prisma/client";
import type { ContinuityForImage } from "./character-reference-builder.js";
import type { CharacterReferenceResolveResult } from "./character-reference-resolve.js";
import { resolveImageGenerationProvider } from "../providers/image-generation-registry.js";
import type { ImageFailureClass, ImageGenerationResult } from "../providers/image-generation.js";

export type FailureClass = ImageFailureClass;

export type ProviderRequest = {
  projectId: string;
  scene: Scene;
  prompt: string;
  variant: "primary" | "fallback";
  attempt: number;
  outputRoot: string;
  continuity?: ContinuityForImage;
  characterReferenceContext?: Pick<CharacterReferenceResolveResult, "fingerprint" | "portraits">;
  /** @deprecated Route selection is now owned by the image provider adapter. */
  openAiRoutePlan?: { route: "generations" | "edits"; effectiveModel: string } | null;
  referenceImageAbsolutePaths?: string[];
};

export type ProviderResult = ImageGenerationResult;

export function getSceneVisualProviderIdentity(): { provider: string; model: string } {
  const resolution = resolveImageGenerationProvider();
  return resolution.identity;
}

export async function generateSceneVisual(req: ProviderRequest): Promise<ProviderResult> {
  const resolution = resolveImageGenerationProvider(req.characterReferenceContext?.portraits.length ?? 0);
  return resolution.provider.generate(req);
}
