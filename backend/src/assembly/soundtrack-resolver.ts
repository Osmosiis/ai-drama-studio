import { access, mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { CoreMediaError, CoreMediaFailureCode } from "../core-media/core-media-errors.js";
import { allowResolverCueFallback } from "../core-media/core-media-policy.js";
import { runFfmpeg } from "./ffmpeg-runner.js";

type ResolvedTrack = {
  cueId: string | null;
  selectedCueId: string;
  absolutePath: string;
  fallbackUsed: boolean;
};

const SOUNDTRACK_CUE_FREQUENCY: Record<string, number> = {
  bed_tension_low: 146,
  bed_tension_mid: 196,
  bed_reveal_sting: 261,
  bed_sad_piano: 174,
  bed_romantic_haze: 220,
  bed_thriller_tick: 311,
  fallback_default: 180,
};

function knownCue(cueId: string | null): string {
  if (!cueId) return "fallback_default";
  if (cueId in SOUNDTRACK_CUE_FREQUENCY) return cueId;
  if (!allowResolverCueFallback()) {
    throw new CoreMediaError(
      `Unknown soundtrack cue: ${cueId}`,
      CoreMediaFailureCode.CONFIGURATION,
    );
  }
  return "fallback_default";
}

/** Lavfi sine output does not always define filter expression `T`; use numeric fade start. */
function safeDurationSec(d: number): number {
  if (!Number.isFinite(d) || d <= 0) return 1;
  return Math.max(1, d);
}

export async function resolveSoundtrack(input: {
  outputRoot: string;
  cueId: string | null;
  durationSec: number;
}): Promise<ResolvedTrack> {
  const durationSec = safeDurationSec(input.durationSec);
  const selectedCueId = knownCue(input.cueId);
  const fallbackUsed = selectedCueId !== input.cueId;
  const dir = resolve(input.outputRoot, "audio-library", "soundtrack");
  const abs = resolve(dir, `${selectedCueId}-${Math.max(1, Math.round(durationSec))}s.wav`);
  try {
    await access(abs);
    return { cueId: input.cueId, selectedCueId, absolutePath: abs, fallbackUsed };
  } catch {
    // generate below
  }

  await mkdir(dirname(abs), { recursive: true });
  const freq = SOUNDTRACK_CUE_FREQUENCY[selectedCueId] ?? SOUNDTRACK_CUE_FREQUENCY.fallback_default;
  const fadeOutStartSec = Math.max(0, durationSec - 0.45).toFixed(3);
  const out = await runFfmpeg([
    "-f",
    "lavfi",
    "-i",
    `sine=frequency=${freq}:sample_rate=48000:duration=${durationSec}`,
    "-af",
    `volume=0.08,afade=t=in:st=0:d=0.35,afade=t=out:st=${fadeOutStartSec}:d=0.45`,
    "-c:a",
    "pcm_s16le",
    abs,
  ]);
  if (!out.ok) {
    throw new Error(`soundtrack_resolution_failed:${out.failureReason ?? "ffmpeg_failed"}`);
  }
  return { cueId: input.cueId, selectedCueId, absolutePath: abs, fallbackUsed };
}

