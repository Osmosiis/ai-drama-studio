import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export type FfmpegResult = {
  ok: boolean;
  command: string[];
  stdout: string;
  stderr: string;
  failureReason?: string;
};

export type ProbeStream = {
  codec_type?: string;
  width?: number;
  height?: number;
  duration?: string;
};

export type ProbeFormat = {
  duration?: string;
  size?: string;
};

export type ProbeResult = {
  streams: ProbeStream[];
  format: ProbeFormat;
};

function classifyFailure(stderr: string): string {
  const s = stderr.toLowerCase();
  if (s.includes("no such file")) return "input_missing";
  if (s.includes("invalid data")) return "invalid_input_data";
  if (s.includes("subtitle")) return "subtitle_processing_failed";
  if (s.includes("concat")) return "concat_failed";
  return "ffmpeg_execution_failed";
}

export async function runFfmpeg(args: string[]): Promise<FfmpegResult> {
  try {
    const { stdout, stderr } = await execFileAsync("ffmpeg", ["-y", ...args], {
      maxBuffer: 10 * 1024 * 1024,
    });
    return { ok: true, command: ["ffmpeg", "-y", ...args], stdout, stderr };
  } catch (e) {
    const err = e as { stdout?: string; stderr?: string; message?: string };
    const stderr = `${err.stderr ?? ""}\n${err.message ?? ""}`.trim();
    return {
      ok: false,
      command: ["ffmpeg", "-y", ...args],
      stdout: err.stdout ?? "",
      stderr,
      failureReason: classifyFailure(stderr),
    };
  }
}

export async function runFfprobe(path: string): Promise<ProbeResult | null> {
  try {
    const { stdout } = await execFileAsync(
      "ffprobe",
      [
        "-v",
        "error",
        "-show_streams",
        "-show_format",
        "-print_format",
        "json",
        path,
      ],
      { maxBuffer: 10 * 1024 * 1024 },
    );
    const parsed = JSON.parse(stdout) as ProbeResult;
    if (!parsed || !Array.isArray(parsed.streams) || !parsed.format) return null;
    return parsed;
  } catch {
    return null;
  }
}
