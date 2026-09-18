import { access, mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { CoreMediaError, CoreMediaFailureCode } from "../core-media/core-media-errors.js";
import { allowResolverCueFallback } from "../core-media/core-media-policy.js";
import { runFfmpeg } from "./ffmpeg-runner.js";

type ResolvedAmbient = {
  cueId: string | null;
  selectedCueId: string;
  absolutePath: string;
  fallbackUsed: boolean;
  silenceIntent: boolean;
};

const AMBIENT_NOISE_COLOR: Record<string, string> = {
  amb_room: "white",
  amb_street: "pink",
  amb_rain: "brown",
  amb_phone_static: "violet",
  amb_night: "pink",
  amb_crowd: "white",
  amb_silence: "none",
  fallback_default: "white",
};

function knownCue(cueId: string | null): string {
  if (!cueId) return "fallback_default";
  if (cueId in AMBIENT_NOISE_COLOR) return cueId;
  if (!allowResolverCueFallback()) {
    throw new CoreMediaError(
      `Unknown ambient cue: ${cueId}`,
      CoreMediaFailureCode.CONFIGURATION,
    );
  }
  return "fallback_default";
}

function safeDurationSec(d: number): number {
  if (!Number.isFinite(d) || d <= 0) return 1;
  return Math.max(1, d);
}

export async function resolveAmbient(input: {
  outputRoot: string;
  cueId: string | null;
  durationSec: number;
}): Promise<ResolvedAmbient> {
  const durationSec = safeDurationSec(input.durationSec);
  const selectedCueId = knownCue(input.cueId);
  const fallbackUsed = selectedCueId !== input.cueId;
  const silenceIntent = selectedCueId === "amb_silence";
  const dir = resolve(input.outputRoot, "audio-library", "ambient");
  const abs = resolve(dir, `${selectedCueId}-${Math.max(1, Math.round(durationSec))}s.wav`);
  try {
    await access(abs);
    return { cueId: input.cueId, selectedCueId, absolutePath: abs, fallbackUsed, silenceIntent };
  } catch {
    // generate below
  }

  await mkdir(dirname(abs), { recursive: true });
  const color = AMBIENT_NOISE_COLOR[selectedCueId] ?? AMBIENT_NOISE_COLOR.fallback_default;
  const src =
    color === "none"
      ? `anullsrc=channel_layout=stereo:sample_rate=48000:d=${durationSec}`
      : `anoisesrc=color=${color}:amplitude=0.03:sample_rate=48000:d=${durationSec}`;
  const vol = color === "none" ? "volume=0.0" : "volume=0.05";
  const fadeOutStartSec = Math.max(0, durationSec - 0.35).toFixed(3);
  const out = await runFfmpeg([
    "-f",
    "lavfi",
    "-i",
    src,
    "-af",
    `${vol},afade=t=in:st=0:d=0.25,afade=t=out:st=${fadeOutStartSec}:d=0.35`,
    "-c:a",
    "pcm_s16le",
    abs,
  ]);
  if (!out.ok) {
    throw new Error(`ambient_resolution_failed:${out.failureReason ?? "ffmpeg_failed"}`);
  }
  return { cueId: input.cueId, selectedCueId, absolutePath: abs, fallbackUsed, silenceIntent };
}

