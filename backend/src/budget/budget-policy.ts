import { serverEnv } from "../config/env.js";

export type BudgetStage =
  | "performance_generation"
  | "media_generation"
  | "audio_generation"
  | "subtitle_generation"
  | "assembly"
  | "repair";

export type BudgetPolicy = {
  maxAttemptsPerRun: number;
  maxAttemptsPerScene: number;
  maxAttemptsPerStage: number;
  maxRepairCyclesPerRun: number;
  maxRepeatedFailurePerSceneClass: number;
  softLimitRatio: number;
  estimatedCostCeilingUsd: number;
};

export const DEFAULT_PROVIDER_COST_USD: Record<string, number> = {
  "heuristic-svg-v1": 0.003,
  /** Approximate per-image standard quality (tune to your org). */
  "dall-e-3": 0.08,
  "gpt-image-1": 0.06,
  /** Medium quality 1024x1536 edit with reference images (Dec 2026). Estimate only. */
  "gpt-image-2.6-sunburst": 0.08,
  "sora-2": 0.5,
  /** 8s clip at 12 credits/s, $0.01/credit (Runway list price, Dec 2026). Estimate only. */
  "gen4.5": 0.96,
  /** ~300 characters at $0.08 per 1K (ElevenLabs list price, Dec 2026). Estimate only. */
  eleven_multilingual_v2: 0.024,
  "openai-video-unknown": 0.5,
  "heuristic-audio-json-v1": 0.002,
  "heuristic-vtt-v1": 0.0008,
  "local-assembler": 0.0015,
  unknown: 0.002,
};

export function getBudgetPolicy(): BudgetPolicy {
  const defaults: BudgetPolicy = {
    maxAttemptsPerRun: serverEnv.BUDGET_MAX_ATTEMPTS_PER_RUN,
    maxAttemptsPerScene: serverEnv.BUDGET_MAX_ATTEMPTS_PER_SCENE,
    maxAttemptsPerStage: serverEnv.BUDGET_MAX_ATTEMPTS_PER_STAGE,
    maxRepairCyclesPerRun: serverEnv.BUDGET_MAX_REPAIR_CYCLES,
    maxRepeatedFailurePerSceneClass:
      serverEnv.BUDGET_MAX_REPEATED_FAILURE_PER_SCENE_CLASS,
    softLimitRatio: serverEnv.BUDGET_SOFT_LIMIT_RATIO,
    estimatedCostCeilingUsd: serverEnv.BUDGET_COST_CEILING_USD,
  };
  if (!serverEnv.BUDGET_POLICY_JSON) return defaults;
  try {
    const parsed = JSON.parse(serverEnv.BUDGET_POLICY_JSON) as Partial<BudgetPolicy>;
    return {
      maxAttemptsPerRun: parsed.maxAttemptsPerRun ?? defaults.maxAttemptsPerRun,
      maxAttemptsPerScene:
        parsed.maxAttemptsPerScene ?? defaults.maxAttemptsPerScene,
      maxAttemptsPerStage:
        parsed.maxAttemptsPerStage ?? defaults.maxAttemptsPerStage,
      maxRepairCyclesPerRun:
        parsed.maxRepairCyclesPerRun ?? defaults.maxRepairCyclesPerRun,
      maxRepeatedFailurePerSceneClass:
        parsed.maxRepeatedFailurePerSceneClass ??
        defaults.maxRepeatedFailurePerSceneClass,
      softLimitRatio: parsed.softLimitRatio ?? defaults.softLimitRatio,
      estimatedCostCeilingUsd:
        parsed.estimatedCostCeilingUsd ?? defaults.estimatedCostCeilingUsd,
    };
  } catch {
    return defaults;
  }
}
