import { createHash } from "node:crypto";

function normalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(normalize);
  if (value && typeof value === "object") {
    const obj = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(obj).sort()) out[k] = normalize(obj[k]);
    return out;
  }
  return value;
}

export function stableHash(value: unknown): string {
  const normalized = normalize(value);
  const raw = JSON.stringify(normalized);
  return createHash("sha256").update(raw).digest("hex");
}

export type SceneCacheKeyInput = {
  stageName: "media_generation" | "audio_generation" | "subtitle_generation";
  sceneId: string;
  provider: string;
  model: string;
  /** Provider-owned hash of meaningful generation settings. */
  providerConfigurationFingerprint?: string;
  generationConfigVersion: string;
  /** strict vs fallback affects eligibility; included so policy changes invalidate cache. */
  sceneImageMode: string;
  promptVersion: number | null;
  fallbackVariant: string | null;
  continuityHash: string | null;
  /** Phase 13 — invalidates stills when character portrait reference set changes. */
  characterReferenceFingerprint: string | null;
  /** Phase 13.1 — `text` | `conditioned` | `auto`; invalidates when reference routing policy changes. */
  sceneImageReferenceMode: string | null;
  /** Provider-owned route or mode when it is independently cache-significant. */
  providerRoute: string | null;
  motionPlanHash: string | null;
  audioPlanHash: string | null;
  subtitlePlanHash: string | null;
  upstreamActiveAssetHash: string | null;
};

export function buildSceneCacheKey(input: SceneCacheKeyInput): string {
  return stableHash(input);
}

/** Legacy audio identity used before provider-neutral voice/config fields existed. */
export function buildLegacyAudioCacheKey(input: {
  stageName: "audio_generation";
  sceneId: string;
  continuityHash: string | null;
  motionPlanHash: string | null;
  fallbackVariant: string | null;
  promptVersion: number | null;
  audioPlanHash: string;
  upstreamActiveAssetHash: string | null;
}): string {
  return stableHash({
    stageName: input.stageName,
    sceneId: input.sceneId,
    provider: "heuristic",
    model: "heuristic-audio-json-v1",
    generationConfigVersion: "audio-v5-phase12",
    sceneImageMode: "",
    promptVersion: input.promptVersion,
    fallbackVariant: input.fallbackVariant,
    continuityHash: input.continuityHash,
    characterReferenceFingerprint: null,
    sceneImageReferenceMode: null,
    providerRoute: null,
    motionPlanHash: input.motionPlanHash,
    audioPlanHash: input.audioPlanHash,
    subtitlePlanHash: null,
    upstreamActiveAssetHash: input.upstreamActiveAssetHash,
  });
}
