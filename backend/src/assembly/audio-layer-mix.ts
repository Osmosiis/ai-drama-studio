import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { durationSecFromAudioMedia } from "./audio-mux.js";
import { resolveAmbient } from "./ambient-resolver.js";
import { runFfmpeg } from "./ffmpeg-runner.js";
import { resolveSoundtrack } from "./soundtrack-resolver.js";

function num(v: unknown, fallback: number): number {
  return typeof v === "number" && Number.isFinite(v) ? v : fallback;
}

/** Mix graph needs matching rate/layout for sidechaincompress; voice may be 44.1k/mono from TTS. */
const MIX_AFORMAT =
  "aresample=48000,aformat=sample_fmts=s16:channel_layouts=stereo";

export type MixedSceneAudio = {
  absolutePath: string;
  durationSec: number;
  soundtrack: { requestedCueId: string | null; selectedCueId: string; fallbackUsed: boolean };
  ambient: {
    requestedCueId: string | null;
    selectedCueId: string;
    fallbackUsed: boolean;
    silenceIntent: boolean;
  };
  ffmpeg: { command: string[]; stderr: string };
};

/**
 * Scene-first layered audio mix: voice primary, soundtrack under voice, ambient beneath both.
 */
export async function mixSceneAudioLayers(input: {
  outputRoot: string;
  projectId: string;
  sceneId: string;
  /** Versioned output filename; avoids clobbering prior mixes on disk. */
  outputVersion: number;
  voiceAbsPath: string;
  durationSecHint: number;
  soundtrackCueId: string | null;
  ambientCueId: string | null;
  audioLayerPlan: Record<string, unknown> | null;
}): Promise<MixedSceneAudio> {
  const actualVoiceDur = await durationSecFromAudioMedia(input.voiceAbsPath);
  const durationSec = Math.max(1, Math.max(actualVoiceDur, input.durationSecHint));

  const soundtrack = await resolveSoundtrack({
    outputRoot: input.outputRoot,
    cueId: input.soundtrackCueId,
    durationSec,
  });
  const ambient = await resolveAmbient({
    outputRoot: input.outputRoot,
    cueId: input.ambientCueId,
    durationSec,
  });

  const dir = resolve(input.outputRoot, input.projectId, "scene-audio-mix");
  await mkdir(dir, { recursive: true });
  const abs = resolve(dir, `${input.sceneId}-v${input.outputVersion}.mixed.wav`);
  await mkdir(dirname(abs), { recursive: true });

  const voiceDb = num(input.audioLayerPlan?.voiceDb, 0);
  const soundtrackDb = num(input.audioLayerPlan?.soundtrackDb, -16);
  const ambientDb = num(input.audioLayerPlan?.ambientDb, -22);
  const soundtrackDbEff = ambient.silenceIntent ? -90 : soundtrackDb;
  const ambientDbEff = ambient.silenceIntent ? -90 : ambientDb;

  const fadeOutStart = Math.max(0, durationSec - 0.12).toFixed(3);
  // Fork normalized voice: one tap for sidechain ducking, one for the final mix (FFmpeg pad names must avoid tokens parsed as stream specifiers).
  const voiceChain =
    Math.abs(voiceDb) < 1e-6
      ? `[resa]asplit=2[out_sc][out_mx]`
      : `[resa]volume=${voiceDb}dB[volout];[volout]asplit=2[out_sc][out_mx]`;
  const filter =
    `[0:a]${MIX_AFORMAT}[resa];` +
    `[1:a]${MIX_AFORMAT}[resb];` +
    `[2:a]${MIX_AFORMAT}[resc];` +
    `[resb]volume=${soundtrackDbEff}dB[stm];` +
    `[resc]volume=${ambientDbEff}dB[abm];` +
    voiceChain +
    `;` +
    `[stm][out_sc]sidechaincompress=threshold=0.05:ratio=8:attack=20:release=240:makeup=1[sdc];` +
    `[sdc][abm]amix=inputs=2:normalize=0[bdm];` +
    `[out_mx][bdm]amix=inputs=2:normalize=0,alimiter=limit=0.95,afade=t=in:st=0:d=0.08,afade=t=out:st=${fadeOutStart}:d=0.12[outx]`;

  const out = await runFfmpeg([
    "-i",
    input.voiceAbsPath,
    "-stream_loop",
    "-1",
    "-i",
    soundtrack.absolutePath,
    "-stream_loop",
    "-1",
    "-i",
    ambient.absolutePath,
    "-filter_complex",
    filter,
    "-map",
    "[outx]",
    "-t",
    `${durationSec.toFixed(3)}`,
    "-c:a",
    "pcm_s16le",
    abs,
  ]);
  if (!out.ok) {
    const detail = out.stderr.trim().replace(/\r\n/g, "\n").slice(-4000);
    throw new Error(
      `audio_layer_mix_failed:${out.failureReason ?? "ffmpeg_failed"}:${detail || "(no stderr)"}`,
    );
  }
  return {
    absolutePath: abs,
    durationSec,
    soundtrack: {
      requestedCueId: input.soundtrackCueId,
      selectedCueId: soundtrack.selectedCueId,
      fallbackUsed: soundtrack.fallbackUsed,
    },
    ambient: {
      requestedCueId: input.ambientCueId,
      selectedCueId: ambient.selectedCueId,
      fallbackUsed: ambient.fallbackUsed,
      silenceIntent: ambient.silenceIntent,
    },
    ffmpeg: { command: out.command, stderr: out.stderr },
  };
}

