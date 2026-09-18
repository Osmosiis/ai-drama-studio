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

/** Hook validation failure routes to script-layer repair (opening scene patch). */
export function routeHookRepair(v: ValidationResult): RepairStage | null {
  if (checksHas(v, "hook_performance")) return "script_generation";
  return null;
}
