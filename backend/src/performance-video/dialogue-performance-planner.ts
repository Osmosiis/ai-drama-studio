import { stableHash } from "../lib/cache-key.js";
import type { PerformancePlan } from "./performance-shot-spec.js";

function asObj(v: unknown): Record<string, unknown> | null {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

/**
 * Pull dialogue-ish lines from subtitlePlan when present; else synthesize short reactions from cast.
 */
export function planDialoguePerformance(input: {
  subtitlePlan: unknown;
  castInScene: string[];
  speakingMode: PerformancePlan["speakingMode"];
}): PerformancePlan["dialogueLines"] {
  const sp = asObj(input.subtitlePlan);
  const cues = sp?.cues;
  const lines: PerformancePlan["dialogueLines"] = [];
  if (Array.isArray(cues)) {
    for (const c of cues) {
      const o = asObj(c);
      const text = typeof o?.text === "string" ? o.text.trim() : "";
      const speaker = typeof o?.speaker === "string" ? o.speaker.trim() : input.castInScene[0] ?? "narrator";
      const start = typeof o?.startSec === "number" ? o.startSec : undefined;
      if (text) lines.push({ speaker, line: text, approximateSec: start });
    }
  }

  if (lines.length === 0 && input.speakingMode === "full_speaking") {
    for (const name of input.castInScene.slice(0, 3)) {
      lines.push({
        speaker: name,
        line: `${name} reacts in clear view; mouth visible while speaking this beat.`,
      });
    }
  }

  if (lines.length === 0) {
    lines.push({
      speaker: "narration",
      line: "Voiceover carries story beat; on-screen faces show listening and emotional reactions.",
    });
  }

  return lines;
}

export function environmentFingerprintFromPlan(plan: Pick<PerformancePlan, "inferredEnvironment">): string {
  return stableHash(plan.inferredEnvironment ?? { unknown: true });
}
