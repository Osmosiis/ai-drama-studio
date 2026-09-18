import { access } from "node:fs/promises";
import { runFfprobe, runFfmpeg } from "./ffmpeg-runner.js";

export type RenderedVideoValidationResult = {
  ok: boolean;
  checks: Record<string, unknown>;
  failureReason?: string;
};

export async function validateRenderedVideo(input: {
  absolutePath: string;
  requireSubtitleBurnIn?: boolean;
  minDurationSec?: number;
  expectedWidth?: number;
  expectedHeight?: number;
}): Promise<RenderedVideoValidationResult> {
  const checks: Record<string, unknown> = {};
  try {
    await access(input.absolutePath);
    checks.pathExists = true;
  } catch {
    return { ok: false, checks: { pathExists: false }, failureReason: "render_output_missing" };
  }

  const probe = await runFfprobe(input.absolutePath);
  if (!probe) return { ok: false, checks, failureReason: "ffprobe_failed" };
  const v = probe.streams.find((s) => s.codec_type === "video");
  const a = probe.streams.find((s) => s.codec_type === "audio");
  const duration = Number(probe.format.duration ?? v?.duration ?? "0");
  checks.durationSec = duration;
  checks.videoStreamPresent = !!v;
  checks.audioStreamPresent = !!a;
  checks.width = v?.width ?? null;
  checks.height = v?.height ?? null;
  checks.readable = true;

  if (!v || !a) return { ok: false, checks, failureReason: "missing_audio_or_video_stream" };
  if (duration <= (input.minDurationSec ?? 0.5)) {
    return { ok: false, checks, failureReason: "render_duration_too_short" };
  }
  if (
    input.expectedWidth &&
    input.expectedHeight &&
    (v.width !== input.expectedWidth || v.height !== input.expectedHeight)
  ) {
    return { ok: false, checks, failureReason: "render_resolution_mismatch" };
  }
  // Burned-in subtitle validation is heuristic in v1: require readable video and duration sane.
  if (input.requireSubtitleBurnIn) checks.subtitleMode = "burn_in_assumed";
  const blackScan = await runFfmpeg([
    "-i",
    input.absolutePath,
    "-vf",
    "blackdetect=d=0.4:pix_th=0.10",
    "-an",
    "-f",
    "null",
    "-",
  ]);
  const blackDurMatches = blackScan.stderr.match(/black_duration:([0-9.]+)/g) ?? [];
  let totalBlack = 0;
  for (const m of blackDurMatches) {
    const n = Number(m.split(":")[1] ?? "0");
    if (Number.isFinite(n)) totalBlack += n;
  }
  checks.blackDurationSec = Number(totalBlack.toFixed(3));
  checks.blackRatio = duration > 0 ? Number((totalBlack / duration).toFixed(4)) : 0;

  const silenceScan = await runFfmpeg([
    "-i",
    input.absolutePath,
    "-af",
    "silencedetect=noise=-55dB:d=1.2",
    "-vn",
    "-f",
    "null",
    "-",
  ]);
  const silenceDurMatches = silenceScan.stderr.match(/silence_duration: ([0-9.]+)/g) ?? [];
  let totalSilence = 0;
  for (const m of silenceDurMatches) {
    const n = Number(m.split(": ")[1] ?? "0");
    if (Number.isFinite(n)) totalSilence += n;
  }
  checks.silenceDurationSec = Number(totalSilence.toFixed(3));
  checks.silenceRatio = duration > 0 ? Number((totalSilence / duration).toFixed(4)) : 0;
  checks.notMostlyBlack = (checks.blackRatio as number) < 0.95;
  checks.notMostlySilent = (checks.silenceRatio as number) < 0.995;
  if (!checks.notMostlyBlack) {
    return { ok: false, checks, failureReason: "render_is_mostly_black" };
  }
  if (!checks.notMostlySilent) {
    return { ok: false, checks, failureReason: "render_is_mostly_silent" };
  }
  return { ok: true, checks };
}
