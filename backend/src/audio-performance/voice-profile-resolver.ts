import type { Character } from "@prisma/client";

export type ResolvedVoiceProfile = {
  characterId: string;
  name: string;
  voiceId: string;
  provider: string;
  model: string;
  language: string;
  paceBaseline: number;
  pitchBaseline: number;
  styleTags: string[];
  fallbackVoiceIds: string[];
};

function asObj(v: unknown): Record<string, unknown> | null {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

/**
 * Resolves persistent voice identity per character for Phase 12 continuity.
 * Extends Character.voiceProfile JSON when present.
 */
export function resolveVoiceProfiles(
  characters: Character[],
  targetLanguage: string,
): { profiles: ResolvedVoiceProfile[]; narrator: ResolvedVoiceProfile } {
  const profiles: ResolvedVoiceProfile[] = characters.map((c, i) => {
    const vp = asObj(c.voiceProfile);
    const voiceId =
      vp && typeof vp.voiceId === "string"
        ? vp.voiceId
        : `proj-char-${c.id.slice(0, 8)}-${(i % 8) + 1}`;
    const provider = vp && typeof vp.provider === "string" ? vp.provider : "heuristic";
    const model = vp && typeof vp.model === "string" ? vp.model : "heuristic-tts-v1";
    const fallbackVoiceIds = Array.isArray(vp?.fallbackVoiceIds)
      ? (vp!.fallbackVoiceIds as unknown[]).filter((x): x is string => typeof x === "string")
      : [];
    const styleTags = Array.isArray(vp?.styleTags)
      ? (vp!.styleTags as unknown[]).filter((x): x is string => typeof x === "string")
      : ["dramatic", "neutral"];

    return {
      characterId: c.id,
      name: c.name,
      voiceId,
      provider,
      model,
      language: targetLanguage,
      paceBaseline:
        vp && typeof vp.paceBaseline === "number" ? vp.paceBaseline : 0.55,
      pitchBaseline:
        vp && typeof vp.pitchBaseline === "number" ? vp.pitchBaseline : 0.5,
      styleTags,
      fallbackVoiceIds: fallbackVoiceIds.length
        ? fallbackVoiceIds
        : [`${voiceId}-fallback-${targetLanguage.slice(0, 2)}`],
    };
  });

  const narrator: ResolvedVoiceProfile = {
    characterId: "narrator",
    name: "Narrator",
    voiceId: "narrator-stable-v1",
    provider: "heuristic",
    model: "heuristic-narrator-v1",
    language: targetLanguage,
    paceBaseline: 0.52,
    pitchBaseline: 0.48,
    styleTags: ["intimate", "story"],
    fallbackVoiceIds: ["narrator-alt-v1"],
  };

  return { profiles, narrator };
}

export function voiceProfileMapForMetadata(
  resolved: ReturnType<typeof resolveVoiceProfiles>,
): Record<string, unknown> {
  return {
    narrator: resolved.narrator,
    characters: resolved.profiles,
    phase12Version: "12.2",
  };
}
