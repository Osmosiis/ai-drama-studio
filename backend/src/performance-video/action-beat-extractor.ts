import type { ActionBeat } from "./performance-shot-spec.js";

function asLower(s: string): string {
  return s.toLowerCase();
}

/**
 * Heuristic action beats from scene summary + prompt (v1 — deterministic; LLM optional later).
 */
export function extractActionBeats(input: {
  sceneSummary: string;
  prompt: string;
  castNames: string[];
}): ActionBeat[] {
  const text = `${input.sceneSummary}\n${input.prompt}`.trim();
  const lower = asLower(text);
  const beats: ActionBeat[] = [];
  let order = 0;

  const push = (who: string, beat: string) => {
    beats.push({ order: order++, who, beat });
  };

  if (lower.includes("lion") || lower.includes("attack") || lower.includes("threat")) {
    push("antagonist", "Threat advances; tension rises");
  }
  if (lower.includes("run") || lower.includes("flee") || lower.includes("panic")) {
    push(input.castNames[1] ?? "character", "Reactive movement / urgency");
  }
  if (lower.includes("save") || lower.includes("rescue") || lower.includes("help")) {
    push(input.castNames[0] ?? "hero", "Decisive protective action");
  }
  if (lower.includes("baby") || lower.includes("child") || lower.includes("toddler")) {
    push(input.castNames[0] ?? "child", "Small figure intervenes with surprising agency");
  }

  if (beats.length === 0) {
    const primary = input.castNames[0] ?? "lead";
    push(primary, "Emotional beat plays out in continuous motion");
    push("camera", "Handheld-adjacent coverage; faces readable");
  } else {
    push("camera", "Track action; keep eyelines and spatial continuity");
  }

  return beats;
}
