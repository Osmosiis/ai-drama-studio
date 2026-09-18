import { mkdir, writeFile } from "node:fs/promises";
import { relative, resolve } from "node:path";

export type SubtitleGenerationInput = {
  outputRoot: string;
  projectId: string;
  sceneId: string;
  language: string;
  lines: string[];
  estimatedDurationSec: number;
  attempt: number;
  variant: "primary" | "fallback";
};

export type SubtitleGenerationOutput = {
  uri: string;
  bytes: number;
  format: "vtt";
  generationSource: "heuristic";
  generationModel: "local-vtt";
};

function toTime(sec: number): string {
  const s = Math.max(0, sec);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = Math.floor(s % 60);
  const ms = Math.round((s - Math.floor(s)) * 1000);
  const hh = String(h).padStart(2, "0");
  const mm = String(m).padStart(2, "0");
  const sss = String(ss).padStart(2, "0");
  const mss = String(ms).padStart(3, "0");
  return `${hh}:${mm}:${sss}.${mss}`;
}

export async function generateHeuristicSubtitleTrack(
  input: SubtitleGenerationInput,
): Promise<SubtitleGenerationOutput> {
  const dir = resolve(input.outputRoot, input.projectId, "subtitle-track");
  await mkdir(dir, { recursive: true });
  const filename = `${input.sceneId}-a${input.attempt}-${input.variant}.vtt`;
  const abs = resolve(dir, filename);
  const rel = relative(resolve(input.outputRoot), abs).replace(/\\/g, "/");
  const uri = `asset:///${rel}`;

  const fallback = ["[Music rises]", "[Breathing]", "[Tension builds]"];
  const lines = input.lines.length ? input.lines : fallback;
  const dur = Math.max(4, input.estimatedDurationSec);
  const segment = dur / Math.max(lines.length, 1);

  let vtt = "WEBVTT\n";
  vtt += `Language: ${input.language}\n\n`;
  for (let i = 0; i < lines.length; i++) {
    const start = i * segment;
    const end = Math.min(dur, (i + 1) * segment);
    vtt += `${i + 1}\n`;
    vtt += `${toTime(start)} --> ${toTime(Math.max(start + 0.8, end))}\n`;
    vtt += `${lines[i]}\n\n`;
  }

  await writeFile(abs, vtt, "utf8");
  return {
    uri,
    bytes: Buffer.byteLength(vtt, "utf8"),
    format: "vtt",
    generationSource: "heuristic",
    generationModel: "local-vtt",
  };
}
