import type { Scene } from "@prisma/client";
import type { Asset } from "@prisma/client";

function asObj(v: unknown): Record<string, unknown> | null {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

export type SyncQualityChecks = {
  name: string;
  pass: boolean;
  detail?: string;
}[];

/**
 * Compares scene audio plan duration hints with subtitle span and asset metadata.
 */
export function validateSyncQuality(
  scene: Scene,
  activeAudio: Asset | null,
  activeSubtitle: Asset | null,
): { checks: SyncQualityChecks; ok: boolean } {
  const checks: SyncQualityChecks = [];
  const ap = asObj(scene.audioPlan);
  const est =
    ap && typeof ap.estimatedDurationSec === "number" ? ap.estimatedDurationSec : null;

  const sub = asObj(activeSubtitle?.metadata);
  const subtitleDuration =
    sub && typeof sub.totalDurationSec === "number"
      ? sub.totalDurationSec
      : sub && typeof sub.estimatedDurationSec === "number"
        ? sub.estimatedDurationSec
        : null;

  if (est != null && subtitleDuration != null) {
    const drift = Math.abs(est - subtitleDuration);
    const pass = drift <= Math.max(2, est * 0.15);
    checks.push({
      name: "subtitle_duration_vs_audio_plan",
      pass,
      detail: pass ? `drift=${drift.toFixed(2)}s` : `drift_too_large=${drift.toFixed(2)}s`,
    });
  } else {
    checks.push({
      name: "subtitle_duration_vs_audio_plan",
      pass: true,
      detail: "skipped_no_both_hints",
    });
  }

  const am = asObj(activeAudio?.metadata);
  const metaDur =
    am && typeof am.estimatedDurationSec === "number" ? am.estimatedDurationSec : null;
  if (est != null && metaDur != null) {
    const pass = Math.abs(est - metaDur) <= 1.5;
    checks.push({
      name: "generated_audio_duration_vs_plan",
      pass,
      detail: `plan=${est}s meta=${metaDur}s`,
    });
  } else {
    checks.push({
      name: "generated_audio_duration_vs_plan",
      pass: true,
      detail: "skipped",
    });
  }

  const ok = checks.every((c) => c.pass);
  return { checks, ok };
}
