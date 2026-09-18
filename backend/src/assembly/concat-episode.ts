import { mkdir, writeFile } from "node:fs/promises";
import { dirname, relative, resolve } from "node:path";
import { runFfmpeg, runFfprobe } from "./ffmpeg-runner.js";

export type ConcatEpisodeOutput = {
  uri: string;
  absolutePath: string;
  ffmpeg: { command: string[]; stderr: string };
};

type SegmentPreflight = { absPath: string; durationSec: number; width: number; height: number };

async function preflightSegments(segmentAbsPaths: string[]): Promise<SegmentPreflight[]> {
  if (segmentAbsPaths.length === 0) {
    throw new Error("concat_preflight_failure:no_segments");
  }
  const out: SegmentPreflight[] = [];
  for (const p of segmentAbsPaths) {
    const probe = await runFfprobe(p);
    if (!probe) throw new Error(`concat_preflight_failure:ffprobe_failed:${p}`);
    const v = probe.streams.find((s) => s.codec_type === "video");
    const a = probe.streams.find((s) => s.codec_type === "audio");
    if (!v || !a) throw new Error(`concat_preflight_failure:missing_streams:${p}`);
    const d = Number(probe.format.duration ?? v.duration ?? "0");
    if (!Number.isFinite(d) || d <= 0.3) {
      throw new Error(`concat_preflight_failure:invalid_duration:${p}`);
    }
    out.push({
      absPath: p,
      durationSec: d,
      width: v.width ?? 0,
      height: v.height ?? 0,
    });
  }
  const first = out[0];
  const sameDims = out.every((s) => s.width === first.width && s.height === first.height);
  if (!sameDims) throw new Error("concat_preflight_failure:mismatched_dimensions");
  return out;
}

export async function concatEpisode(input: {
  outputRoot: string;
  projectId: string;
  episodeId: string;
  version: number;
  segmentAbsPaths: string[];
  transitionHints?: string[];
}): Promise<ConcatEpisodeOutput> {
  const outputDir = resolve(input.outputRoot, input.projectId, "final-mp4");
  await mkdir(outputDir, { recursive: true });
  const abs = resolve(outputDir, `${input.episodeId}-v${input.version}.mp4`);
  await mkdir(dirname(abs), { recursive: true });
  const rel = relative(resolve(input.outputRoot), abs).replace(/\\/g, "/");
  const uri = `asset:///${rel}`;

  const segments = await preflightSegments(input.segmentAbsPaths);
  const hints = input.transitionHints ?? [];
  const nonCut = hints.some((h) => h && h !== "cut");
  let out;
  if (!nonCut || segments.length < 2) {
    const listPath = resolve(outputDir, `${input.episodeId}-v${input.version}.concat.txt`);
    const listContent = segments
      .map((p) => `file '${p.absPath.replace(/'/g, "'\\''")}'`)
      .join("\n");
    await writeFile(listPath, listContent, "utf8");
    out = await runFfmpeg([
      "-f",
      "concat",
      "-safe",
      "0",
      "-i",
      listPath,
      "-c:v",
      "libx264",
      "-pix_fmt",
      "yuv420p",
      "-c:a",
      "aac",
      abs,
    ]);
  } else {
    const args: string[] = [];
    for (const p of segments) args.push("-i", p.absPath);
    const baseXfade = 0.35;
    let vRef = "[0:v]";
    let aRef = "[0:a]";
    let timeline = segments[0].durationSec;
    const chains: string[] = [];
    for (let i = 1; i < segments.length; i++) {
      const hint = hints[i - 1] ?? "cut";
      const transition = hint === "dip_to_black" ? "fadeblack" : "fade";
      const xfadeDur = hint === "hold_then_cut" ? 0.08 : baseXfade;
      const nv = `[v${i}]`;
      const na = `[a${i}]`;
      const offset = Math.max(0.001, timeline - xfadeDur);
      chains.push(
        `${vRef}[${i}:v]xfade=transition=${transition}:duration=${xfadeDur}:offset=${offset.toFixed(3)}${nv}`,
      );
      chains.push(`${aRef}[${i}:a]acrossfade=d=${xfadeDur}${na}`);
      vRef = nv;
      aRef = na;
      timeline = timeline + segments[i].durationSec - xfadeDur;
    }
    out = await runFfmpeg([
      ...args,
      "-filter_complex",
      chains.join(";"),
      "-map",
      vRef,
      "-map",
      aRef,
      "-c:v",
      "libx264",
      "-pix_fmt",
      "yuv420p",
      "-c:a",
      "aac",
      abs,
    ]);
  }
  if (!out.ok) throw new Error(out.failureReason ?? "episode_concat_failed");
  return { uri, absolutePath: abs, ffmpeg: { command: out.command, stderr: out.stderr } };
}
