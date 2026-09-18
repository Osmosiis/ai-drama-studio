import type {
  Character,
  Episode,
  Location,
  Project,
  Scene,
  SeriesState,
  StoryBlueprint,
} from "@prisma/client";
import type { LanguageModelGenerationDescriptor } from "../providers/language-model.js";

export type ScenePlanningPatch = {
  sceneId: string;
  prompt: string;
  fallbackPrompt: string;
  motionPlan: Record<string, unknown>;
};

export type HeuristicScenePlanningResult = {
  scenePatches: ScenePlanningPatch[];
  generation?: LanguageModelGenerationDescriptor;
};

const SHOTS = ["close_up", "medium", "wide", "over_shoulder"] as const;
const MOVES = ["hold", "slow_push_in", "pan_left", "pan_right", "tilt_up"] as const;

function shotFor(i: number) {
  return SHOTS[i % SHOTS.length]!;
}

function moveFor(i: number) {
  return MOVES[i % MOVES.length]!;
}

function moodFromBeat(beat: string | null | undefined, tone: string): string {
  const b = (beat ?? "").toLowerCase();
  if (b.includes("hook")) return "urgent reveal";
  if (b.includes("conflict")) return "heated confrontation";
  if (b.includes("escalation")) return "rising pressure";
  if (b.includes("twist")) return "sudden disorientation";
  if (b.includes("payoff")) return "emotional consequence";
  return tone;
}

export function buildHeuristicScenePlanning(
  _project: Project,
  blueprint: StoryBlueprint,
  episodes: (Episode & { scenes: Scene[] })[],
  characters: Character[],
  locations: Location[],
  seriesState: SeriesState | null,
): HeuristicScenePlanningResult {
  const charNames = characters.map((c) => c.name).slice(0, 4);
  const locNames = locations.map((l) => l.name).slice(0, 3);
  const primaryLocation = locNames[0] ?? "primary setting";
  const continuityHint = seriesState
    ? "Use series memory (secrets/conflicts/relationships) to preserve continuity."
    : "Preserve continuity from story blueprint and prior scene context.";

  const patches: ScenePlanningPatch[] = [];
  let idx = 0;

  for (const ep of episodes) {
    for (const sc of ep.scenes) {
      const audio = sc.audioPlan as Record<string, unknown> | null;
      const subtitle = sc.subtitlePlan as Record<string, unknown> | null;
      const shot = shotFor(idx);
      const move = moveFor(idx);
      const mood = moodFromBeat(sc.beatType, blueprint.tone);
      const summary =
        (typeof audio?.narration === "string" && audio.narration) ||
        sc.sceneSummary ||
        `Part ${ep.partNumber} scene ${sc.sceneNumber}`;
      const cast = charNames.length ? charNames.join(", ") : "lead cast";
      const estSecFromAudio =
        typeof audio?.estimatedDurationSec === "number"
          ? audio.estimatedDurationSec
          : null;
      const lines =
        Array.isArray(subtitle?.lines) && subtitle.lines.every((l) => typeof l === "string")
          ? (subtitle.lines as string[])
          : [];
      const subtitleSeed = lines[0] ?? "";
      const locationId = locations[0]?.id ?? null;
      const characterIds = characters.map((c) => c.id).slice(0, 4);
      const transitionHint =
        idx === 0 ? "cold_open" : idx % 3 === 0 ? "match_cut" : idx % 2 === 0 ? "cut" : "crossfade";

      const basePrompt = [
        "9:16 vertical cinematic drama frame.",
        `Episode ${ep.partNumber}, scene ${sc.sceneNumber}.`,
        `Beat: ${sc.beatType ?? "dramatic transition"}.`,
        `Mood: ${mood}.`,
        `Location: ${primaryLocation}.`,
        `Participants: ${cast}.`,
        `Scene intent: ${summary}.`,
        subtitleSeed ? `Subtitle anchor: ${subtitleSeed}` : "",
        continuityHint,
      ].join(" ");

      const fallbackPrompt = [
        "9:16 vertical fallback composition.",
        "Simplify background and reduce action complexity while preserving cast continuity.",
        `Scene intent: ${summary}.`,
      ].join(" ");

      patches.push({
        sceneId: sc.id,
        prompt: basePrompt,
        fallbackPrompt,
        motionPlan: {
          source: "heuristic",
          shotType: shot,
          cameraMove: move,
          transitionHint,
          emotionTag: mood,
          locationId,
          characterIds,
          continuityInjected: !!seriesState,
          promptVersion: 1,
          fallbackVariant: "simplified_composition_v1",
          retryAware: {
            fallbackVariant: "simplified_composition_v1",
            byFailureClass: {
              character_drift: "lock wardrobe + closer framing",
              environment_drift: "simplify background + repeat anchor props",
              framing_failure: "center face in upper third, reduce motion",
              low_emotional_clarity: "increase close-ups + reaction timing",
              motion_mismatch: "switch to hold/slow_push_in and shorten transition",
            },
            nextRetryHints: [
              "switch to tighter close-up framing",
              "reduce crowd/background density",
              "stabilize camera motion",
            ],
          },
          camera: {
            shotType: shot,
            moveType: move,
            lensHint: shot === "wide" ? "24mm" : "35-50mm",
          },
          pacing: {
            beat: sc.beatType ?? "drama",
            holdSeconds: move === "hold" ? 2.2 : 1.6,
            transition: transitionHint,
            estimatedDurationSec: estSecFromAudio,
          },
          framingRules: {
            verticalSafeZones: true,
            keepFaceInUpperThird: true,
            avoidEdgeCropOnFaces: true,
          },
          moodRules: {
            tone: blueprint.tone,
            emotionalFraming: mood,
            colorTemperature: mood.includes("urgent") ? "cool-neutral" : "warm-neutral",
          },
          injections: {
            continuityShaped: !!seriesState,
            characters: charNames,
            locations: locNames,
            phase4ArtifactsUsed: {
              usedAudioPlan: !!audio,
              usedSubtitlePlan: !!subtitle,
            },
          },
        },
      });
      idx += 1;
    }
  }

  return { scenePatches: patches };
}
