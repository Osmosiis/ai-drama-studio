import { access } from "node:fs/promises";
import { runFfprobe } from "../assembly/ffmpeg-runner.js";
import { serverEnv } from "../config/env.js";

export type PerformanceClipValidation = {
  ok: boolean;
  checks: { name: string; pass: boolean; detail?: string }[];
  failureReason?: string;
};

/**
 * Video performance asset validation (video stream required; audio optional on source clip).
 */
export async function validatePerformanceClip(input: {
  absolutePath: string;
  minDurationSec?: number;
}): Promise<PerformanceClipValidation> {
  const checks: PerformanceClipValidation["checks"] = [];
  const reportOnly = serverEnv.PERFORMANCE_VIDEO_MODE === "report";

  try {
    await access(input.absolutePath);
    checks.push({ name: "performance_clip_path_exists", pass: true });
  } catch {
    checks.push({
      name: "performance_clip_path_exists",
      pass: reportOnly,
      detail: "missing_file",
    });
    return {
      ok: reportOnly,
      checks,
      failureReason: "performance_clip_missing",
    };
  }

  const probe = await runFfprobe(input.absolutePath);
  if (!probe) {
    checks.push({ name: "performance_clip_ffprobe", pass: reportOnly, detail: "ffprobe_failed" });
    return {
      ok: reportOnly,
      checks,
      failureReason: "performance_clip_ffprobe_failed",
    };
  }

  const v = probe.streams.find((s) => s.codec_type === "video");
  const duration = Number(probe.format.duration ?? v?.duration ?? "0");
  checks.push({
    name: "performance_clip_video_stream",
    pass: !!v,
    detail: v ? `codec video` : "no_video_stream",
  });
  checks.push({
    name: "performance_clip_duration_sane",
    pass: duration > (input.minDurationSec ?? 0.4),
    detail: `durationSec=${duration}`,
  });

  const minW = typeof v?.width === "number" ? v.width >= 64 : false;
  checks.push({
    name: "performance_clip_resolution_readable",
    pass: minW,
    detail: v ? `${v.width}x${v.height}` : "no_dims",
  });

  const coreOk =
    !!v && duration > (input.minDurationSec ?? 0.4) && minW;
  if (!coreOk && reportOnly) {
    return {
      ok: true,
      checks: checks.map((c) => ({ ...c, pass: true, detail: `${c.detail ?? ""} (report_mode)` })),
      failureReason: undefined,
    };
  }
  return {
    ok: coreOk,
    checks,
    failureReason: coreOk ? undefined : "performance_clip_invalid",
  };
}
