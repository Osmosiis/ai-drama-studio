import type { ValidationResult } from "@prisma/client";
import type { RepairStage } from "./repair-routing.js";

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

/** Phase 12 audio metadata gaps route to audio regeneration. */
export function routeAudioPerformanceRepair(v: ValidationResult): RepairStage | null {
  if (checksHas(v, "voice_profile_map_present")) return "audio_generation";
  if (checksHas(v, "audio_layer_plan_present")) return "audio_generation";
  if (checksHas(v, "spoken_script_echo")) return "audio_generation";
  return null;
}
