import type { Scene } from "@prisma/client";
import {
  buildCharacterLocationHints,
  buildVisualContinuityLockBlock,
  portraitAnchorLines,
  type ContinuityForImage,
} from "./character-reference-builder.js";

const MAX_PROMPT_CHARS = 3800;

export type ImagePromptContext = {
  scenePrompt: string;
  motionPlan: Record<string, unknown> | null;
  continuityBlock: string;
  /** Phase 13 — optional; prepended after base instructions when present. */
  continuityLockBlock?: string;
};

function shotHint(mp: Record<string, unknown> | null): string {
  if (!mp) return "";
  const shot = typeof mp.shotType === "string" ? mp.shotType : "";
  const move = typeof mp.cameraMove === "string" ? mp.cameraMove : "";
  const emotion = typeof mp.emotionTag === "string" ? mp.emotionTag : "";
  const transition = typeof mp.transitionHint === "string" ? mp.transitionHint : "";
  const parts = [
    shot && `Shot: ${shot}`,
    move && `Camera: ${move}`,
    emotion && `Mood/emotion: ${emotion}`,
    transition && `Transition note: ${transition}`,
  ].filter(Boolean);
  return parts.length ? `\n${parts.join(". ")}.` : "";
}

/**
 * Single string for the image model: vertical drama still, continuity, scene prompt, motion hints.
 */
export function normalizeSceneImagePrompt(ctx: ImagePromptContext): string {
  const lock = ctx.continuityLockBlock?.trim() ?? "";
  const base = [
    "Vertical 9:16 cinematic drama still. Photoreal or high-end streaming drama look.",
    "No UI, no captions, no watermark, no text in the image.",
    lock,
    ctx.continuityBlock.trim(),
    ctx.scenePrompt.trim(),
    shotHint(ctx.motionPlan),
  ]
    .filter((s) => s.length > 0)
    .join("\n\n");

  if (base.length <= MAX_PROMPT_CHARS) return base;
  return `${base.slice(0, MAX_PROMPT_CHARS - 20)}\n…(trimmed)`;
}

export type BuildImagePromptOptions = {
  /** Resolved character portrait refs (names for anchor lines only; images are not sent to DALL·E 3 generations). */
  portraitNames?: Array<{ name: string; role: string }>;
};

/**
 * @param effectiveSceneLine — use `req.prompt` from orchestration (includes fallback retry hints).
 */
export function buildImagePromptFromScene(
  scene: Scene,
  continuity: ContinuityForImage,
  effectiveSceneLine?: string,
  options?: BuildImagePromptOptions,
): string {
  const prompt = (effectiveSceneLine ?? scene.prompt)?.trim() ?? "";
  const mp = (scene.motionPlan ?? null) as Record<string, unknown> | null;
  const continuityBlock = buildCharacterLocationHints(continuity);
  const anchors = options?.portraitNames?.length
    ? portraitAnchorLines(options.portraitNames)
    : [];
  const continuityLockBlock =
    anchors.length || continuity.characters.length || continuity.locations.length
      ? buildVisualContinuityLockBlock({ portraitAnchors: anchors })
      : "";
  return normalizeSceneImagePrompt({
    scenePrompt: prompt,
    motionPlan: mp,
    continuityBlock,
    continuityLockBlock: continuityLockBlock || undefined,
  });
}