import { prisma } from "../lib/prisma.js";
import {
  DEFAULT_PROVIDER_COST_USD,
  type BudgetPolicy,
  type BudgetStage,
} from "./budget-policy.js";

function asObj(v: unknown): Record<string, unknown> | null {
  return v && typeof v === "object" && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : null;
}

export type BudgetUsage = {
  attemptsThisRun: number;
  attemptsByStage: Record<string, number>;
  attemptsByScene: Record<string, number>;
  repairCyclesThisRun: number;
  repeatedFailureBySceneClass: Record<string, number>;
  estimatedCostUsd: number;
  estimatedCacheSavingsUsd: number;
  softWarnings: string[];
  hardStops: string[];
  blockedScenes: string[];
};

export async function collectBudgetUsage(projectId: string, runId?: string): Promise<BudgetUsage> {
  const run = runId
    ? await prisma.pipelineRun.findUnique({ where: { id: runId } })
    : await prisma.pipelineRun.findFirst({
        where: { projectId },
        orderBy: { startedAt: "desc" },
      });
  const since = run?.startedAt;
  const events = await prisma.pipelineEvent.findMany({
    where: {
      projectId,
      ...(since ? { createdAt: { gte: since } } : {}),
    },
    orderBy: { createdAt: "desc" },
    take: 5000,
  });
  const assets = await prisma.asset.findMany({
    where: {
      projectId,
      ...(since ? { createdAt: { gte: since } } : {}),
      ownerType: "scene",
      assetType: {
        in: [
          "scene_still",
          "scene_performance_video",
          "audio_mix",
          "scene_mixed_audio",
          "subtitle_track",
        ],
      },
    },
    orderBy: { createdAt: "desc" },
    take: 10000,
  });
  const validations = await prisma.validationResult.findMany({
    where: {
      projectId,
      passFail: "fail",
      ...(since ? { createdAt: { gte: since } } : {}),
    },
    orderBy: { createdAt: "desc" },
    take: 5000,
  });

  const attemptsByStage: Record<string, number> = {};
  const attemptsByScene: Record<string, number> = {};
  let attemptsThisRun = 0;
  let estimatedCostUsd = 0;

  for (const a of assets) {
    const m = asObj(a.metadata);
    const stage = (m?.stageName as string | undefined) ?? "unknown";
    attemptsByStage[stage] = (attemptsByStage[stage] ?? 0) + 1;
    attemptsByScene[a.ownerId] = (attemptsByScene[a.ownerId] ?? 0) + 1;
    attemptsThisRun += 1;
    const model = (m?.modelIdentity as string | undefined) ?? "unknown";
    estimatedCostUsd += DEFAULT_PROVIDER_COST_USD[model] ?? DEFAULT_PROVIDER_COST_USD.unknown;
  }

  let estimatedCacheSavingsUsd = 0;
  let repairCyclesThisRun = 0;
  for (const ev of events) {
    const p = asObj(ev.payload);
    if (ev.stage === "repair" && p && p.trigger) repairCyclesThisRun += 1;
    if (p && p.cacheHit === true) {
      const stage = ev.stage;
      const fromPayload =
        p && typeof p.modelIdentity === "string" ? p.modelIdentity : null;
      const modeled =
        fromPayload ??
        (stage === "performance_generation"
          ? "sora-2"
          : stage === "media_generation"
            ? "heuristic-svg-v1"
            : stage === "audio_generation"
            ? "heuristic-audio-json-v1"
            : "heuristic-vtt-v1");
      estimatedCacheSavingsUsd +=
        DEFAULT_PROVIDER_COST_USD[modeled] ?? DEFAULT_PROVIDER_COST_USD.unknown;
    }
  }

  const repeatedFailureBySceneClass: Record<string, number> = {};
  for (const v of validations) {
    const key = `${v.ownerId}:${v.failureType ?? "unknown"}`;
    repeatedFailureBySceneClass[key] = (repeatedFailureBySceneClass[key] ?? 0) + 1;
  }

  return {
    attemptsThisRun,
    attemptsByStage,
    attemptsByScene,
    repairCyclesThisRun,
    repeatedFailureBySceneClass,
    estimatedCostUsd: Number(estimatedCostUsd.toFixed(4)),
    estimatedCacheSavingsUsd: Number(estimatedCacheSavingsUsd.toFixed(4)),
    softWarnings: [],
    hardStops: [],
    blockedScenes: [],
  };
}

export function evaluateBudget(
  usage: BudgetUsage,
  policy: BudgetPolicy,
  stage: BudgetStage,
  sceneId?: string,
) {
  const softWarnings: string[] = [];
  const hardStops: string[] = [];
  const blockedScenes: string[] = [];
  const sceneAttempts = sceneId ? (usage.attemptsByScene[sceneId] ?? 0) : 0;
  const stageAttempts = usage.attemptsByStage[stage] ?? 0;

  if (usage.attemptsThisRun >= Math.floor(policy.maxAttemptsPerRun * policy.softLimitRatio)) {
    softWarnings.push("attempts_per_run_soft_limit");
  }
  if (usage.attemptsThisRun >= policy.maxAttemptsPerRun) {
    hardStops.push("attempts_per_run_hard_limit");
  }
  if (stageAttempts >= Math.floor(policy.maxAttemptsPerStage * policy.softLimitRatio)) {
    softWarnings.push("attempts_per_stage_soft_limit");
  }
  if (stageAttempts >= policy.maxAttemptsPerStage) {
    hardStops.push("attempts_per_stage_hard_limit");
  }
  if (sceneId && sceneAttempts >= Math.floor(policy.maxAttemptsPerScene * policy.softLimitRatio)) {
    softWarnings.push("attempts_per_scene_soft_limit");
  }
  if (sceneId && sceneAttempts >= policy.maxAttemptsPerScene) {
    hardStops.push("attempts_per_scene_hard_limit");
    blockedScenes.push(sceneId);
  }
  if (sceneId) {
    const repeatedForScene = Object.entries(usage.repeatedFailureBySceneClass)
      .filter(([k]) => k.startsWith(`${sceneId}:`))
      .some(([, n]) => n >= policy.maxRepeatedFailurePerSceneClass);
    if (repeatedForScene) {
      hardStops.push("repeated_failure_per_scene_class_hard_limit");
      if (!blockedScenes.includes(sceneId)) blockedScenes.push(sceneId);
    }
  }
  if (
    usage.repairCyclesThisRun >= Math.floor(policy.maxRepairCyclesPerRun * policy.softLimitRatio)
  ) {
    softWarnings.push("repair_cycles_soft_limit");
  }
  if (usage.repairCyclesThisRun >= policy.maxRepairCyclesPerRun) {
    hardStops.push("repair_cycles_hard_limit");
  }
  if (usage.estimatedCostUsd >= policy.estimatedCostCeilingUsd * policy.softLimitRatio) {
    softWarnings.push("estimated_cost_soft_limit");
  }
  if (usage.estimatedCostUsd >= policy.estimatedCostCeilingUsd) {
    hardStops.push("estimated_cost_hard_limit");
  }
  return {
    allow: hardStops.length === 0,
    softWarnings,
    hardStops,
    blockedScenes,
  };
}
