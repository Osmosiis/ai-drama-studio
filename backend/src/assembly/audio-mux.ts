import { runFfprobe } from "./ffmpeg-runner.js";

export async function durationSecFromAudioMedia(path: string): Promise<number> {
  const probe = await runFfprobe(path);
  const a = probe?.streams.find((s) => s.codec_type === "audio");
  const dur = Number(probe?.format.duration ?? a?.duration ?? "0");
  if (Number.isFinite(dur) && dur > 0) return Math.max(1, dur);
  return 8;
}
