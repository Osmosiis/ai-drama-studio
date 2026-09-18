import type { Scene } from "@prisma/client";
import { selectAmbientCue } from "./ambient-selector.js";
import { selectSoundtrackCue } from "./soundtrack-selector.js";

function asObj(v: unknown): Record<string, unknown> | null {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

export type AudioLayerPlan = {
  voiceDb: number;
  soundtrackDb: number;
  ambientDb: number;
  soundtrackCueId: string;
  ambientCueId: string;
  mixNotes: string;
};

/** Voice stays above bed; beds are negative dB relative to mix bus. */
export function buildAudioLayerPlan(scene: Scene): AudioLayerPlan {
  const ap = asObj(scene.audioPlan);
  const emotionTag =
    ap && typeof ap.emotionTag === "string" ? ap.emotionTag : undefined;
  const loc =
    ap && typeof ap.location === "string" ? ap.location : undefined;
  const st = selectSoundtrackCue({ beatType: scene.beatType, emotionTag });
  const am = selectAmbientCue({ locationHint: loc, beatType: scene.beatType });
  return {
    voiceDb: 0,
    soundtrackDb: -16,
    ambientDb: -22,
    soundtrackCueId: st.id,
    ambientCueId: am.id,
    mixNotes: `soundtrack=${st.label};ambient=${am.label};voice_priority`,
  };
}
