import type { ValidationResult } from "@prisma/client";

function checksHas(v: ValidationResult, key: string): boolean {
  const checks = (v.checks as unknown[] | null) ?? [];
  return checks.some(
    (c) =>
      typeof c === "object" &&
      c !== null &&
      (c as Record<string, unknown>).name === key &&
      (c as Record<string, unknown>).pass === false,
  );
}

/** Maps Phase 14 performance validation failures to `performance_generation` repair stage. */
export function routePerformanceVideoRepair(v: ValidationResult): "performance_generation" | null {
  if (checksHas(v, "performance_clip_valid")) return "performance_generation";
  if (checksHas(v, "speaking_sync_audio_vs_plan_duration")) return "performance_generation";
  if (checksHas(v, "speaking_sync_performance_clip_vs_audio")) return "performance_generation";
  if (checksHas(v, "performance_environment_continuity")) return "performance_generation";
  if (checksHas(v, "performance_plan_present")) return "performance_generation";
  if (checksHas(v, "active_scene_performance_video_ready")) return "performance_generation";
  return null;
}
