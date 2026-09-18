import { execFile } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { relative, resolve } from "node:path";
import { promisify } from "node:util";
import { CoreMediaError, CoreMediaFailureCode } from "../core-media/core-media-errors.js";

const execFileAsync = promisify(execFile);

export type AudioGenerationInput = {
  outputRoot: string;
  projectId: string;
  sceneId: string;
  narration: string;
  dialogue: string[];
  sourceLanguage: string;
  targetLanguage: string;
  estimatedDurationSec: number;
  attempt: number;
  variant: "primary" | "fallback";
  voiceMap: Record<string, unknown>;
};

export type AudioGenerationOutput = {
  uri: string;
  bytes: number;
  format: "wav";
  generationSource: "heuristic";
  generationModel: "local-audio-wave-v1";
};

export async function generateHeuristicAudioPlan(
  input: AudioGenerationInput,
): Promise<AudioGenerationOutput> {
  const dir = resolve(input.outputRoot, input.projectId, "audio-mix");
  await mkdir(dir, { recursive: true });
  const filename = `${input.sceneId}-a${input.attempt}-${input.variant}.wav`;
  const abs = resolve(dir, filename);
  const rel = relative(resolve(input.outputRoot), abs).replace(/\\/g, "/");
  const uri = `asset:///${rel}`;
  const durationSec = Math.max(1, Math.round(input.estimatedDurationSec));
  const toneFreq = 220 + (input.sceneId.length % 7) * 40;

  try {
    await execFileAsync(
      "ffmpeg",
      [
        "-y",
        "-f",
        "lavfi",
        "-i",
        `sine=frequency=${toneFreq}:sample_rate=48000:duration=${durationSec}`,
        "-af",
        "volume=0.20",
        "-c:a",
        "pcm_s16le",
        abs,
      ],
      { maxBuffer: 10 * 1024 * 1024 },
    );
  } catch (e) {
    throw new CoreMediaError(
      e instanceof Error ? e.message : "ffmpeg_heuristic_audio_failed",
      CoreMediaFailureCode.PROVIDER_REQUEST,
      { cause: e },
    );
  }

  const sidecar = {
    sceneId: input.sceneId,
    generationSource: "heuristic",
    generationModel: "local-audio-wave-v1",
    sourceLanguage: input.sourceLanguage,
    targetLanguage: input.targetLanguage,
    estimatedDurationSec: durationSec,
    narration: input.narration,
    dialogue: input.dialogue,
    voiceMap: input.voiceMap,
    tracks: [
      { type: "narration", gainDb: -3 },
      { type: "dialogue", gainDb: -2 },
      { type: "ambience", gainDb: -12 },
    ],
  };
  await writeFile(`${abs}.json`, JSON.stringify(sidecar, null, 2), "utf8");

  return {
    uri,
    bytes: 0,
    format: "wav",
    generationSource: "heuristic",
    generationModel: "local-audio-wave-v1",
  };
}
