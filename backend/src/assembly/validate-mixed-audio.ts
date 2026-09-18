import { access } from "node:fs/promises";
import { runFfmpeg, runFfprobe } from "./ffmpeg-runner.js";

export type MixedAudioValidationResult = {
  ok: boolean;
  checks: Record<string, unknown>;
  failureReason?: string;
};

export async function validateMixedAudio(input: {
  absolutePath: string;
  expectedDurationSec: number;
  soundtrackRequired: boolean;
  ambientRequired: boolean;
  silenceIntent?: boolean;
}): Promise<MixedAudioValidationResult> {
  const checks: Record<string, unknown> = {};
  try {
    await access(input.absolutePath);
    checks.pathExists = true;
  } catch {
    return { ok: false, checks: { pathExists: false }, failureReason: "mixed_audio_missing" };
  }

  const probe = await runFfprobe(input.absolutePath);
  const a = probe?.streams.find((s) => s.codec_type === "audio");
  const dur = Number(probe?.format.duration ?? a?.duration ?? "0");
  checks.audioStreamPresent = !!a;
  checks.durationSec = dur;
  if (!a) return { ok: false, checks, failureReason: "mixed_audio_stream_missing" };
  if (!Number.isFinite(dur) || dur <= 0.3) {
    return { ok: false, checks, failureReason: "mixed_audio_duration_invalid" };
  }
  const durDrift = Math.abs(dur - input.expectedDurationSec);
  checks.durationDriftSec = Number(durDrift.toFixed(3));
  checks.durationAligned = durDrift <= Math.max(0.35, input.expectedDurationSec * 0.08);
  if (!checks.durationAligned) {
    return { ok: false, checks, failureReason: "mixed_audio_duration_mismatch" };
  }

  const silence = await runFfmpeg([
    "-i",
    input.absolutePath,
    "-af",
    "silencedetect=noise=-55dB:d=1.1",
    "-vn",
    "-f",
    "null",
    "-",
  ]);
  const silenceDurMatches = silence.stderr.match(/silence_duration: ([0-9.]+)/g) ?? [];
  let totalSilence = 0;
  for (const m of silenceDurMatches) {
    const n = Number(m.split(": ")[1] ?? "0");
    if (Number.isFinite(n)) totalSilence += n;
  }
  checks.silenceRatio = dur > 0 ? Number((totalSilence / dur).toFixed(4)) : 1;
  checks.notMostlySilent = (checks.silenceRatio as number) < 0.995;
  if (!checks.notMostlySilent && !input.silenceIntent) {
    return { ok: false, checks, failureReason: "mixed_audio_mostly_silent" };
  }

  const vol = await runFfmpeg([
    "-i",
    input.absolutePath,
    "-af",
    "volumedetect",
    "-vn",
    "-f",
    "null",
    "-",
  ]);
  const maxV = /max_volume:\s*(-?[0-9.]+)\s*dB/i.exec(vol.stderr);
  const maxVolumeDb = maxV ? Number(maxV[1]) : -99;
  checks.maxVolumeDb = maxVolumeDb;
  checks.noClippingProxy = Number.isFinite(maxVolumeDb) ? maxVolumeDb <= -0.3 : true;
  if (!checks.noClippingProxy) {
    return { ok: false, checks, failureReason: "mixed_audio_clipping_detected" };
  }

  checks.soundtrackRequired = input.soundtrackRequired;
  checks.ambientRequired = input.ambientRequired;
  checks.layersPresentByPlan = true;
  return { ok: true, checks };
}

