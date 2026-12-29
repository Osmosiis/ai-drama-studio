import type { Character, Location, Scene } from "@prisma/client";
import { stableHash } from "../lib/cache-key.js";
import { extractActionBeats } from "./action-beat-extractor.js";
import {
  environmentFingerprint,
  buildPerformanceEnvironment,
} from "./performance-environment-builder.js";
import {
  environmentFingerprintFromPlan,
  planDialoguePerformance,
} from "./dialogue-performance-planner.js";
import { CLIP_SPEC_VERSION, type PerformancePlan } from "./performance-shot-spec.js";

function asObj(v: unknown): Record<string, unknown> | null {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

function castDensityNames(characters: Character[], maxNames: number): string[] {
  return characters.slice(0, Math.max(1, maxNames)).map((c) => c.name);
}

function speakingModeFromProfile(profile: unknown): PerformancePlan["speakingMode"] {
  const o = asObj(profile);
  const m = o && typeof o.speakingMode === "string" ? o.speakingMode : "";
  if (m === "full_speaking" || m === "narration_first") return m;
  return "full_speaking";
}

function castDensityCap(profile: unknown): number {
  const o = asObj(profile);
  const d = o && typeof o.castDensity === "string" ? o.castDensity : "medium";
  if (d === "minimal") return 2;
  if (d === "rich") return 6;
  return 4;
}

/**
 * Build a persisted `performancePlan` for a scene from project continuity + scene script fields.
 */
export function buildPerformanceScenePlan(input: {
  scene: Scene;
  sourceStory: string;
  characters: Character[];
  locations: Location[];
  blueprintTone: string | null;
  performanceProfile: unknown;
}): PerformancePlan {
  const maxCast = castDensityCap(input.performanceProfile);
  const castInScene = castDensityNames(input.characters, maxCast);
  const inferred = buildPerformanceEnvironment({
    sourceStory: input.sourceStory,
    sceneSummary: input.scene.sceneSummary ?? "",
    scenePrompt: input.scene.prompt ?? "",
    locations: input.locations,
    characters: input.characters,
  });
  const envFp = environmentFingerprint(inferred);
  const actionBeats = extractActionBeats({
    sceneSummary: input.scene.sceneSummary ?? "",
    prompt: input.scene.prompt ?? "",
    castNames: castInScene,
  });
  const speakingMode = speakingModeFromProfile(input.performanceProfile);
  const dialogueLines = planDialoguePerformance({
    subtitlePlan: input.scene.subtitlePlan,
    castInScene,
    speakingMode,
  });

  const motion = asObj(input.scene.motionPlan);
  const cameraBeat =
    typeof motion?.cameraMove === "string" && motion.cameraMove !== "hold"
      ? `Camera: ${motion.cameraMove}; maintain cinematic human scale`
      : "Camera: slow handheld tracking; faces and gestures readable";

  const continuityHint = input.characters
    .map((c) => `${c.name} (${c.role})`)
    .slice(0, maxCast)
    .join("; ");

  const speakingBlock =
    speakingMode === "full_speaking"
      ? "PRIMARY: visible on-screen speaking — mouths move with dialogue; eyelines match; no giant text overlays."
      : "PRIMARY: performance faces react while narration carries story; subtle mouth motion on reactions.";

  const performancePrompt = [
    "Cinematic live-action performance clip, vertical 9:16, photoreal humans/animals as scripted.",
    `Tone: ${input.blueprintTone ?? "dramatic"}.`,
    `Environment: ${inferred.label} (${inferred.setting}, ${inferred.density}, ${inferred.timeOfDay}, mood ${inferred.mood}).`,
    `Cast focus: ${continuityHint}.`,
    `Scene: ${((input.scene.sceneSummary ?? "").trim() || input.scene.prompt?.slice(0, 400)) ?? ""}`,
    speakingBlock,
    `Action beats: ${actionBeats.map((b) => `${b.who}: ${b.beat}`).join(" | ")}`,
    `Dialogue performance: ${dialogueLines.map((d) => `${d.speaker}: ${d.line}`).join(" / ")}`,
  ].join("\n");

  // Match the clip to the scene's planned narration, within Runway's 2-10 second range.
  const audio = asObj(input.scene.audioPlan);
  const spoken = String(audio?.spokenScript ?? audio?.narration ?? "");
  const spokenSec = spoken.split(/\s+/).filter(Boolean).length / 2.5;
  const estimated = Math.max(Number(audio?.estimatedDurationSec) || 0, spokenSec);
  const targetDurationSec = estimated > 0 ? Math.min(10, Math.max(2, Math.round(estimated))) : 8;

  return {
    clipSpecVersion: CLIP_SPEC_VERSION,
    targetDurationSec,
    castInScene,
    actionBeats,
    cameraBeat,
    environmentFingerprint: envFp,
    speakingMode,
    dialogueLines,
    performancePrompt,
    inferredEnvironment: inferred,
  };
}

export function performancePlanHash(plan: PerformancePlan): string {
  return stableHash({
    clipSpecVersion: plan.clipSpecVersion,
    environmentFingerprint: plan.environmentFingerprint,
    speakingMode: plan.speakingMode,
    castInScene: plan.castInScene,
    actionBeats: plan.actionBeats,
    cameraBeat: plan.cameraBeat,
    dialogueFingerprint: environmentFingerprintFromPlan(plan),
  });
}
