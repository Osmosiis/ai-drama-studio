import type { Asset } from "@prisma/client";

function asObj(v: unknown): Record<string, unknown> | null {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

export type AudioPerformanceChecks = {
  name: string;
  pass: boolean;
  detail?: string;
}[];

/**
 * Validates Phase 12 audio performance metadata on active audio_mix asset.
 * Falls back to scene `audioPlan` when asset predates Phase 12 metadata (cache-safe transition).
 */
export function validateAudioPerformanceMetadata(
  activeAudio: Asset | null,
  sceneAudioPlan?: unknown,
): {
  checks: AudioPerformanceChecks;
  ok: boolean;
} {
  const checks: AudioPerformanceChecks = [];
  const plan = asObj(sceneAudioPlan);
  if (!activeAudio) {
    checks.push({ name: "audio_performance_metadata", pass: false, detail: "no_audio" });
    return { checks, ok: false };
  }
  const m = asObj(activeAudio.metadata);
  const hasVoiceMeta =
    m &&
    (asObj(m.voiceProfileMap) !== null ||
      (typeof m.voiceMap === "object" && m.voiceMap !== null));
  const hasVoicePlan =
    plan &&
    (typeof plan.voiceCastingHint === "object" || typeof plan.spokenScript === "string");
  const hasVoice = !!(hasVoiceMeta || hasVoicePlan);
  checks.push({
    name: "voice_profile_map_present",
    pass: hasVoice,
    detail: hasVoice ? "ok" : "missing_voice_profile_map",
  });

  const hasLayerMeta =
    m && typeof m.audioLayerPlan === "object" && m.audioLayerPlan !== null;
  const hasLayerPlan = plan && typeof plan.audioLayerPlan === "object" && plan.audioLayerPlan !== null;
  const hasLayer = !!(hasLayerMeta || hasLayerPlan);
  checks.push({
    name: "audio_layer_plan_present",
    pass: hasLayer,
    detail: hasLayer ? "ok" : "missing_audio_layer_plan",
  });

  const hasMarkupMeta = m && typeof m.spokenScript === "string" && m.spokenScript.length > 0;
  const hasMarkupPlan = plan && typeof plan.spokenScript === "string" && plan.spokenScript.length > 0;
  const hasMarkup = !!(hasMarkupMeta || hasMarkupPlan);
  checks.push({
    name: "spoken_script_echo",
    pass: hasMarkup,
    detail: hasMarkup ? "ok" : "missing_spoken_script_in_metadata",
  });

  const ok = checks.every((c) => c.pass);
  return { checks, ok };
}
