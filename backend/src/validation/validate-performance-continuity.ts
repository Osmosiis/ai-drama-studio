import type { Scene } from "@prisma/client";
import { parsePerformancePlan } from "../performance-video/performance-shot-spec.js";
import { serverEnv } from "../config/env.js";

export type PerformanceContinuityResult = {
  checks: { name: string; pass: boolean; detail?: string }[];
};

/**
 * Lightweight cross-scene continuity hints for performance mode (environment fingerprint drift).
 */
export function validatePerformanceContinuityForScene(input: {
  scene: Scene;
  previousScene: Scene | null;
}): PerformanceContinuityResult {
  const checks: PerformanceContinuityResult["checks"] = [];
  const reportOnly = serverEnv.PERFORMANCE_VIDEO_MODE === "report";

  const cur = parsePerformancePlan(input.scene.performancePlan);
  const prev = input.previousScene ? parsePerformancePlan(input.previousScene.performancePlan) : null;

  if (!cur) {
    checks.push({
      name: "performance_plan_present",
      pass: reportOnly,
      detail: "missing_performance_plan",
    });
    return { checks };
  }

  checks.push({ name: "performance_plan_present", pass: true, detail: "ok" });

  if (!prev) {
    checks.push({
      name: "performance_environment_continuity",
      pass: true,
      detail: "first_scene",
    });
  } else if (prev.environmentFingerprint === cur.environmentFingerprint) {
    checks.push({
      name: "performance_environment_continuity",
      pass: true,
      detail: "aligned",
    });
  } else {
    checks.push({
      name: "performance_environment_continuity",
      pass: reportOnly,
      detail: "environment_fingerprint_shift_vs_previous_scene",
    });
  }

  return { checks };
}
