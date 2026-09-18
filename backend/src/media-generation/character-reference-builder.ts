/**
 * Compact continuity text for image prompts (character bible + locations + world tone).
 * Keeps token budget small; JSON traits are summarized as short lines.
 */

export type ContinuityForImage = {
  blueprintTone?: string | null;
  characters: Array<{
    name: string;
    role: string;
    ageRange?: string | null;
    appearanceTraits: unknown;
    wardrobeTraits: unknown;
  }>;
  locations: Array<{
    name: string;
    description: string;
    visualTraits: unknown;
  }>;
};
function summarizeTraits(label: string, v: unknown, maxLen: number): string {
  if (v == null) return "";
  try {
    const s = typeof v === "string" ? v : JSON.stringify(v);
    const t = s.replace(/\s+/g, " ").trim();
    if (!t) return "";
    return `${label}: ${t.length > maxLen ? `${t.slice(0, maxLen)}…` : t}`;
  } catch {
    return "";
  }
}

function ageLine(ageRange: string | null | undefined): string {
  const s = ageRange?.trim();
  return s ? `Age read: ${s}.` : "";
}

/**
 * Phase 13 — serialized drama: lock recurring faces, wardrobe, and location palette across episodes.
 * (Provider is text-only for DALL·E 3 generations; identity reinforcement is prompt-based.)
 * Character/location detail stays in `buildCharacterLocationHints` to avoid duplicate token spend.
 */
export function buildVisualContinuityLockBlock(input: {
  /** One line per character with an approved reference portrait on file. */
  portraitAnchors: string[];
}): string {
  const lines: string[] = [
    "MULTI-EPISODE VISUAL CONTINUITY (non-negotiable):",
    "Maintain the same recognizable actors for named characters across scenes and episodes.",
    "Do not change ethnicity, apparent age band, face shape, hair length/color, or signature wardrobe colors unless the scene text explicitly demands a change.",
    "Keep location color grading and architectural style consistent with the Continuity section.",
  ];
  if (input.portraitAnchors.length) {
    lines.push("ESTABLISHED LOOK (approved reference portraits on file — same person, same face):");
    for (const p of input.portraitAnchors) lines.push(`- ${p}`);
  }
  return lines.join("\n");
}

export function portraitAnchorLines(portraits: Array<{ name: string; role: string }>): string[] {
  return portraits.map(
    (p) =>
      `${p.name} (${p.role}): preserve facial structure, skin tone, hairstyle, and recurring costume silhouette.`,
  );
}

export function buildCharacterLocationHints(input: ContinuityForImage): string {
  const lines: string[] = [];
  if (input.blueprintTone?.trim()) {
    lines.push(`Story tone: ${input.blueprintTone.trim()}`);
  }
  for (const c of input.characters) {
    const bits = [
      `${c.name} (${c.role})`,
      ageLine(c.ageRange ?? null),
      summarizeTraits("look", c.appearanceTraits, 220),
      summarizeTraits("wardrobe", c.wardrobeTraits, 160),
    ].filter(Boolean);
    if (bits.length) lines.push(bits.join(". "));
  }
  for (const loc of input.locations) {
    const vis = summarizeTraits("visuals", loc.visualTraits, 200);
    const desc = loc.description?.trim();
    const head = desc && desc.length > 180 ? `${desc.slice(0, 180)}…` : desc;
    lines.push([`Location: ${loc.name}`, head, vis].filter(Boolean).join(". "));
  }
  if (!lines.length) return "";
  return `Continuity:\n${lines.join("\n")}`;
}