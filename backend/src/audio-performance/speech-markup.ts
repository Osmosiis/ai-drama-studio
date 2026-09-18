import { deliveryForEmotionTag } from "./emotion-delivery-map.js";

function asObj(v: unknown): Record<string, unknown> | null {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

export type SpeechSegment = {
  text: string;
  role: "narration" | "dialogue";
  deliveryMarkup: {
    pace: string;
    intensity: number;
    pauseAfterSec: number;
    emphasisWords?: string[];
  };
  emotionTag?: string;
};

/**
 * Derives speech markup + prosody hints from flat narration/dialogue (Phase 12 human delivery layer).
 */
export function buildSpeechMarkupForScene(audioPlan: Record<string, unknown>): {
  spokenScript: string;
  segments: SpeechSegment[];
  deliverySummary: string;
} {
  const emotionTag =
    typeof audioPlan.emotionTag === "string"
      ? audioPlan.emotionTag
      : typeof audioPlan.beatEmotion === "string"
        ? audioPlan.beatEmotion
        : "tension";
  const style = deliveryForEmotionTag(emotionTag);

  const narration =
    typeof audioPlan.narration === "string" ? audioPlan.narration.trim() : "";
  const dialogue = Array.isArray(audioPlan.dialogue)
    ? audioPlan.dialogue.filter((x): x is string => typeof x === "string")
    : [];

  const segments: SpeechSegment[] = [];
  if (narration) {
    const emphasisWords = pickEmphasisWords(narration, 2);
    segments.push({
      text: narration,
      role: "narration",
      emotionTag,
      deliveryMarkup: {
        pace: style.pace,
        intensity: style.intensity,
        pauseAfterSec: style.pauseAfterSec,
        emphasisWords,
      },
    });
  }
  for (const line of dialogue) {
    const dStyle = deliveryForEmotionTag(emotionTag);
    segments.push({
      text: line,
      role: "dialogue",
      emotionTag,
      deliveryMarkup: {
        pace: dStyle.pace,
        intensity: Math.min(1, dStyle.intensity + 0.05),
        pauseAfterSec: dStyle.pauseAfterSec,
        emphasisWords: pickEmphasisWords(line, 2),
      },
    });
  }

  const spokenScript = [narration, ...dialogue.map((d) => d.replace(/^[^:]+:\s*/, ""))].join(" | ");

  return {
    spokenScript: spokenScript.slice(0, 4000),
    segments,
    deliverySummary: `${emotionTag};${style.pace};${style.intensity.toFixed(2)}`,
  };
}

function pickEmphasisWords(s: string, max: number): string[] {
  const words = s.split(/\s+/).filter((w) => w.length > 4);
  return words.slice(0, max);
}

/**
 * Merges Phase 12 fields into audio plan JSON.
 */
export function mergeSpeechMarkupIntoAudioPlan(
  audioPlan: Record<string, unknown>,
): Record<string, unknown> {
  const { spokenScript, segments, deliverySummary } = buildSpeechMarkupForScene(audioPlan);
  const pausePlan = segments.map((s, i) => ({
    index: i,
    pauseAfterSec: s.deliveryMarkup.pauseAfterSec,
  }));
  return {
    ...audioPlan,
    phase12Version: "12.1",
    spokenScript,
    deliveryMarkup: { segments, deliverySummary },
    pausePlan,
    emotionTag: audioPlan.emotionTag ?? "tension",
    targetSpeechDurationMs:
      typeof audioPlan.estimatedDurationSec === "number"
        ? Math.round(audioPlan.estimatedDurationSec * 1000)
        : undefined,
  };
}
