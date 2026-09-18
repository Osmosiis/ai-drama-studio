import { serverEnv } from "../config/env.js";

/**
 * Effective mode for core media honesty (cue substitution, synthetic subtitle fillers, etc.).
 * Defaults to SCENE_IMAGE_MODE when CORE_MEDIA_MODE is unset so one knob can govern both.
 */
export function effectiveCoreMediaMode(): "strict" | "fallback" {
  return serverEnv.effectiveCoreMediaMode;
}

/** Production always behaves as strict for silent substitutions (aligned with SCENE_IMAGE_MODE). */
export function allowResolverCueFallback(): boolean {
  return serverEnv.NODE_ENV !== "production" && effectiveCoreMediaMode() === "fallback";
}

/**
 * When subtitle plan yields no lines, heuristic generator can mint synthetic stage-direction cues.
 * Allowed only in non-production fallback mode.
 */
export function allowEmptySubtitlePlanSyntheticCues(): boolean {
  return serverEnv.NODE_ENV !== "production" && effectiveCoreMediaMode() === "fallback";
}
