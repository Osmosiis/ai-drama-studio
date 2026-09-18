import type { Episode, Scene } from "@prisma/client";
import { scoreHookLine } from "./hook-engine.js";

function asObj(v: unknown): Record<string, unknown> | null {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

export type HookValidationResult = {
  ok: boolean;
  checks: Record<string, unknown>;
  failureReason?: string;
};

/**
 * Validates hook for the first scene of an episode (opening beat).
 */
export function validateHookPerformance(
  episode: Episode,
  firstScene: Scene | null,
): HookValidationResult {
  const checks: Record<string, unknown> = {};
  if (!episode.hook || episode.hook.trim().length < 8) {
    checks.hook_present = false;
    return {
      ok: false,
      checks,
      failureReason: "episode_hook_missing_or_too_short",
    };
  }
  checks.hook_present = true;

  if (!firstScene) {
    checks.first_scene_exists = false;
    return { ok: false, checks, failureReason: "no_opening_scene" };
  }
  checks.first_scene_exists = true;

  const ap = asObj(firstScene.audioPlan);
  const narration = ap && typeof ap.narration === "string" ? ap.narration.trim() : "";
  checks.opening_narration_nonempty = narration.length >= 12;
  if (!checks.opening_narration_nonempty) {
    return { ok: false, checks, failureReason: "opening_narration_missing" };
  }

  const anchorHook =
    ap && typeof ap.openingHookLine === "string" && ap.openingHookLine.trim().length > 0
      ? ap.openingHookLine.trim()
      : episode.hook.trim();
  const hookNorm = anchorHook.toLowerCase();
  const narrNorm = narration.toLowerCase();
  const hookEmbedded =
    narrNorm.includes(hookNorm.slice(0, Math.min(24, hookNorm.length))) ||
    hookNorm
      .slice(0, 18)
      .split(/\s+/)
      .some((w) => w.length > 2 && narrNorm.includes(w));

  checks.hook_echo_in_first_segment = hookEmbedded;
  if (!hookEmbedded) {
    return { ok: false, checks, failureReason: "hook_not_reflected_in_opening_narration" };
  }

  const scored = scoreHookLine(narration.split(/[.!?]/)[0] ?? narration);
  checks.hook_line_score = scored.score;
  checks.hook_tension_proxy = scored.score >= 0.5;
  if (scored.score < 0.35) {
    return { ok: false, checks, failureReason: "opening_line_low_tension_proxy" };
  }

  const hookType = ap && typeof ap.hookType === "string" ? ap.hookType : null;
  checks.hook_type_recorded = !!hookType;
  const hookScoreMeta = ap && typeof ap.hookScore === "number" ? ap.hookScore : null;
  checks.hook_score_recorded = hookScoreMeta != null;

  return { ok: true, checks };
}
