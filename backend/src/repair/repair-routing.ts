import type { ValidationResult } from "@prisma/client";
import { routeAudioPerformanceRepair } from "./repair-audio-performance.js";
import { routeHookRepair } from "./repair-hook-routing.js";
import { routePerformanceVideoRepair } from "./performance-video-routing.js";

export type RepairStage =
  | "performance_generation"
  | "media_generation"
  | "audio_generation"
  | "subtitle_generation"
  | "assembly"
  | "script_generation";

function checksHas(v: ValidationResult, key: string): boolean {
  const checks = (v.checks as unknown[] | null) ?? [];
  return checks.some(
    (c) => typeof c === "object" && c !== null && (c as Record<string, unknown>).name === key && (c as Record<string, unknown>).pass === false,
  );
}

export function routeRepairStage(v: ValidationResult): RepairStage {
  const hook = routeHookRepair(v);
  if (hook) return hook;
  const perf = routePerformanceVideoRepair(v);
  if (perf) return perf;
  const audioPerf = routeAudioPerformanceRepair(v);
  if (audioPerf) return audioPerf;
  if (checksHas(v, "subtitle_duration_vs_audio_plan")) return "subtitle_generation";
  if (checksHas(v, "generated_audio_duration_vs_plan")) return "audio_generation";
  if (checksHas(v, "scene_still_character_reference_coverage")) return "media_generation";
  if (checksHas(v, "visual_drift_reference_similarity")) return "media_generation";
  if (checksHas(v, "visual_drift_episode_chain")) return "media_generation";

  if (v.failureType === "final_output_failure") return "assembly";
  if (v.failureType === "assembly_prerequisite_failure") {
    if (checksHas(v, "active_scene_performance_video_ready")) return "performance_generation";
    if (checksHas(v, "active_scene_still_ready")) return "media_generation";
    if (checksHas(v, "active_audio_mix_ready")) return "audio_generation";
    if (checksHas(v, "active_subtitle_track_ready")) return "subtitle_generation";
    return "assembly";
  }
  if (checksHas(v, "scene_mixed_audio_asset_valid")) return "assembly";
  if (v.ownerType === "episode") return "assembly";
  if (checksHas(v, "active_scene_still_ready")) return "media_generation";
  if (checksHas(v, "active_audio_mix_ready")) return "audio_generation";
  if (checksHas(v, "active_subtitle_track_ready")) return "subtitle_generation";
  return "assembly";
}
