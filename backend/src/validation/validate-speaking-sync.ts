import type { Asset, Scene } from "@prisma/client";
import { runFfprobe } from "../assembly/ffmpeg-runner.js";
import { assetRootAbsolutePath, serverEnv } from "../config/env.js";
import { parsePerformancePlan } from "../performance-video/performance-shot-spec.js";

function assetRelPath(uri: string): string | null {
  if (!uri.startsWith("asset:///")) return null;
  return uri.slice("asset:///".length);
}

export type SpeakingSyncResult = {
  checks: { name: string; pass: boolean; detail?: string }[];
};

/**
 * v1: dialogue audio duration vs performance plan target; optional clip duration if performance asset active.
 */
export async function validateSpeakingSyncForScene(input: {
  scene: Scene;
  audioAsset: Asset | null;
  performanceAsset: Asset | null;
}): Promise<SpeakingSyncResult> {
  const checks: SpeakingSyncResult["checks"] = [];
  const reportOnly = serverEnv.PERFORMANCE_VIDEO_MODE === "report";
  const plan = parsePerformancePlan(input.scene.performancePlan);
  const target = plan?.targetDurationSec ?? 8;
  const root = assetRootAbsolutePath();

  if (!input.audioAsset || input.audioAsset.status !== "ready") {
    checks.push({
      name: "speaking_sync_audio_present",
      pass: false,
      detail: "no_ready_audio",
    });
    return { checks };
  }

  const rel = assetRelPath(input.audioAsset.uri);
  const abs = rel ? `${root}/${rel}`.replace(/\\/g, "/") : null;
  if (!abs) {
    checks.push({ name: "speaking_sync_audio_present", pass: false, detail: "bad_uri" });
    return { checks };
  }

  const probe = await runFfprobe(abs);
  const a = probe?.streams.find((s) => s.codec_type === "audio");
  const dur = Number(probe?.format.duration ?? a?.duration ?? "0");
  const delta = Math.abs(dur - target);
  const passDur = delta <= Math.max(2.5, target * 0.35);
  checks.push({
    name: "speaking_sync_audio_vs_plan_duration",
    pass: passDur || reportOnly,
    detail: `audioSec=${dur} targetSec=${target} delta=${delta.toFixed(2)}`,
  });

  if (input.performanceAsset?.status === "ready") {
    const prel = assetRelPath(input.performanceAsset.uri);
    const pabs = prel ? `${root}/${prel}`.replace(/\\/g, "/") : null;
    if (pabs) {
      const pprobe = await runFfprobe(pabs);
      const v = pprobe?.streams.find((s) => s.codec_type === "video");
      const vdur = Number(pprobe?.format.duration ?? v?.duration ?? "0");
      const passClip = vdur >= 0.4 && Math.abs(vdur - dur) <= Math.max(3, target * 0.5);
      checks.push({
        name: "speaking_sync_performance_clip_vs_audio",
        pass: passClip || reportOnly,
        detail: `clipSec=${vdur} audioSec=${dur}`,
      });
    }
  }

  return { checks };
}
