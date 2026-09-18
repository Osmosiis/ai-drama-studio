import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));

export type AppConfig = {
  pipeline: {
    maxSceneRetries: number;
    maxRepairCycles: number;
    stageTimeoutMs: number;
  };
  validation: {
    minQualityScore: number;
    requireVerticalAspect: boolean;
  };
};

let cached: AppConfig | null = null;

export function loadConfig(): AppConfig {
  if (cached) return cached;
  const path = join(here, "../../../config/default.json");
  const raw = readFileSync(path, "utf-8");
  cached = JSON.parse(raw) as AppConfig;
  return cached;
}
