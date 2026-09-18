import type { Episode, Project, Scene } from "@prisma/client";
import { buildAudioLayerPlan } from "../audio-performance/audio-layer-plan.js";
import { mergeSpeechMarkupIntoAudioPlan } from "../audio-performance/speech-markup.js";
import type { ScriptScenePatch } from "../script/heuristic-script.js";
import { composeOpeningHookLine } from "./hook-engine.js";

function asObj(v: unknown): Record<string, unknown> | null {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

/**
 * Phase 12: hook-first opening, speech markup, layer plan hints, multilingual speech fields.
 * Called after LLM/heuristic script patches are built, before persisting to DB.
 */
export function enhanceScriptPatchesForPhase12(
  project: Project,
  episodes: (Episode & { scenes: Scene[] })[],
  patches: ScriptScenePatch[],
): ScriptScenePatch[] {
  const sceneById = new Map<string, Scene>();
  const episodeBySceneId = new Map<string, Episode>();
  for (const ep of episodes) {
    for (const sc of ep.scenes) {
      sceneById.set(sc.id, sc);
      episodeBySceneId.set(sc.id, ep);
    }
  }

  return patches.map((patch) => {
    const sc = sceneById.get(patch.sceneId);
    const ep = episodeBySceneId.get(patch.sceneId);
    if (!sc || !ep) return patch;

    let audioPlan = { ...patch.audioPlan } as Record<string, unknown>;
    const subtitlePlan = { ...patch.subtitlePlan } as Record<string, unknown>;

    if (sc.sceneNumber === 1) {
      const { hookLine, hookType, hookScore } = composeOpeningHookLine({
        episodeHook: ep.hook,
        storySeed: project.sourceStory.slice(0, 800),
        title: project.title,
      });
      audioPlan.hookType = hookType;
      audioPlan.hookScore = hookScore;
      audioPlan.openingHookLine = hookLine;
      const narr = typeof audioPlan.narration === "string" ? audioPlan.narration : "";
      const hookLower = hookLine.toLowerCase();
      const narrLower = narr.toLowerCase();
      if (!narrLower.includes(hookLower.slice(0, Math.min(24, hookLower.length)))) {
        audioPlan.narration = `${hookLine} ${narr}`.trim();
      }
      audioPlan.beatEmotion =
        typeof audioPlan.beatEmotion === "string" ? audioPlan.beatEmotion : "suspense";
    }

    audioPlan.emotionTag =
      typeof audioPlan.emotionTag === "string"
        ? audioPlan.emotionTag
        : inferEmotionFromBeat(sc.beatType);

    audioPlan = mergeSpeechMarkupIntoAudioPlan(audioPlan);

    const layer = buildAudioLayerPlan({
      ...sc,
      audioPlan,
      beatType: sc.beatType,
    } as Scene);
    audioPlan.audioLayerPlan = layer;
    audioPlan.soundtrackCue = layer ? { id: layer.soundtrackCueId } : undefined;
    audioPlan.ambientCue = layer ? { id: layer.ambientCueId } : undefined;

    const targetLang = project.targetLanguage;
    const sourceLang = project.sourceLanguage;
    const spokenLocalized =
      typeof audioPlan.spokenScript === "string" ? audioPlan.spokenScript : "";
    subtitlePlan.spokenLocalized = spokenLocalized;
    const lineArray = Array.isArray(subtitlePlan.lines)
      ? (subtitlePlan.lines as unknown[]).filter((x): x is string => typeof x === "string")
      : Array.isArray(subtitlePlan.segments)
        ? (subtitlePlan.segments as { text?: string }[]).map((x) => x.text ?? "").filter(Boolean)
        : [];
    subtitlePlan.subtitleSafe = lineArray;
    subtitlePlan.localizationMode =
      sourceLang === targetLang ? "monolingual" : "spoken_first";
    subtitlePlan.targetLanguage = targetLang;
    subtitlePlan.sourceLanguage = sourceLang;

    return {
      ...patch,
      audioPlan,
      subtitlePlan,
    };
  });
}

function inferEmotionFromBeat(beat: string | null | undefined): string {
  const b = (beat ?? "").toLowerCase();
  if (/hook|opening/.test(b)) return "suspense";
  if (/payoff|reveal|twist/.test(b)) return "shock";
  if (/escalat|crisis/.test(b)) return "anger";
  if (/tension|conflict/.test(b)) return "tension";
  return "tension";
}
