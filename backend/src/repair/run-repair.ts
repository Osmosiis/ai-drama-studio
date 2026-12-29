import type { ValidationResult } from "@prisma/client";
import { runAssemblyForProject } from "../assembly/run-assembly.js";
import { runAudioGenerationForProject } from "../audio-generation/run-audio-generation.js";
import { emitBudgetEvent } from "../budget/budget-events.js";
import { getBudgetPolicy } from "../budget/budget-policy.js";
import { collectBudgetUsage, evaluateBudget } from "../budget/run-budget-check.js";
import { runMediaGenerationForProject } from "../media-generation/run-media-generation.js";
import { runPerformanceGenerationForProject } from "../performance-video/run-performance-generation.js";
import { prisma } from "../lib/prisma.js";
import { repairOpeningSceneHook } from "../script/repair-opening-hook.js";
import { runSubtitleGenerationForProject } from "../subtitle-generation/run-subtitle-generation.js";
import { routeRepairStage } from "./repair-routing.js";
import { decideRetryPolicy } from "./retry-policy.js";

export type RunRepairResult = {
  triggeredCount: number;
  byStage: Record<string, number>;
  attemptsByStage: Record<string, number>;
  fallbackUsedByStage: Record<string, boolean>;
  unresolvedByStage: Record<string, number>;
  remainingFailures: number;
};

/** Regenerating a paid clip is a billable call, so only an explicit manual repair may do it. */
async function usesPaidVideo(projectId: string): Promise<boolean> {
  const project = await prisma.project.findUnique({ where: { id: projectId } });
  const video = (project?.providerSelections as { video?: unknown } | null | undefined)?.video;
  return video === "runway" || video === "openai";
}

export async function runRepairForProject(
  projectId: string,
  trigger: "auto" | "manual",
  runId?: string,
): Promise<RunRepairResult> {
  const failed = await prisma.validationResult.findMany({
    where: { projectId, passFail: "fail" },
    orderBy: { createdAt: "desc" },
  });
  if (!failed.length) {
    return {
      triggeredCount: 0,
      byStage: {},
      attemptsByStage: {},
      fallbackUsedByStage: {},
      unresolvedByStage: {},
      remainingFailures: 0,
    };
  }

  const stages = failed.map(routeRepairStage);
  const budgetPolicy = getBudgetPolicy();
  const byStage: Record<string, number> = {};
  for (const s of stages) byStage[s] = (byStage[s] ?? 0) + 1;
  let unresolved = 0;
  const stageUnresolved: Record<string, number> = {};
  const stageAttempts: Record<string, number> = {};
  const stageFallbackUsed: Record<string, boolean> = {};

  async function executeStage(stage: string, v: ValidationResult): Promise<number> {
    if (stage === "script_generation") {
      if (v.ownerType !== "scene") return 0;
      try {
        await repairOpeningSceneHook(projectId, v.ownerId);
        return 0;
      } catch {
        return 1;
      }
    }
    if (stage === "performance_generation") {
      if (trigger !== "manual" && (await usesPaidVideo(projectId))) return 1;
      const res = await runPerformanceGenerationForProject(projectId, {
        onlyFailedScenes: true,
        runId,
      });
      return res.failures.length;
    }
    if (stage === "media_generation") {
      const res = await runMediaGenerationForProject(projectId, {
        onlyFailedScenes: true,
        runId,
      });
      return res.failures.length;
    }
    if (stage === "audio_generation") {
      const res = await runAudioGenerationForProject(projectId, {
        onlyFailedScenes: true,
        runId,
      });
      return res.failures.length;
    }
    if (stage === "subtitle_generation") {
      const res = await runSubtitleGenerationForProject(projectId, {
        onlyFailedScenes: true,
        runId,
      });
      return res.failures.length;
    }
    if (stage === "assembly") {
      const res = await runAssemblyForProject(projectId, { runId });
      return res.failures.length;
    }
    return 0;
  }

  for (const v of failed) {
    const routed = routeRepairStage(v);
    const policy = decideRetryPolicy(routed, v);
    const targetStage = policy.rerouteStage ?? policy.stage;
    let left = 1;
    const usageAtStart = await collectBudgetUsage(projectId, runId);
    const budgetDecision = evaluateBudget(usageAtStart, budgetPolicy, "repair");
    if (!budgetDecision.allow) {
      unresolved += 1;
      await emitBudgetEvent({
        projectId,
        runId,
        stage: "repair",
        message: "Auto repair halted by budget policy",
        payload: {
          validationId: v.id,
          ownerType: v.ownerType,
          ownerId: v.ownerId,
          hardStops: budgetDecision.hardStops,
          softWarnings: budgetDecision.softWarnings,
          attemptsThisRun: usageAtStart.attemptsThisRun,
          repairCyclesThisRun: usageAtStart.repairCyclesThisRun,
          retryBudgetExhausted: true,
        },
      });
      continue;
    }

    let lastAttempt = 0;
    let usedFallback = false;

    for (let attempt = 1; attempt <= policy.maxAttempts; attempt++) {
      lastAttempt = attempt;
      const fallbackActivated =
        policy.fallbackFromAttempt !== null && attempt >= policy.fallbackFromAttempt;
      if (fallbackActivated) usedFallback = true;
      left = await executeStage(targetStage, v);
      await prisma.pipelineEvent.create({
        data: {
          projectId,
          ...(runId ? { runId } : {}),
          stage: "repair",
          level: left > 0 ? "warn" : "info",
          message: `Repair decision executed for ${v.ownerType}:${v.ownerId}`,
          payload: {
            validationId: v.id,
            ownerType: v.ownerType,
            ownerId: v.ownerId,
            failureClass: policy.failureClass,
            retryStrategy: policy.strategy,
            attemptNumber: attempt,
            maxAttempts: policy.maxAttempts,
            fallbackActivated,
            rerouteStage: policy.rerouteStage,
            targetStage,
            retryBudgetExhausted: false,
          },
        },
      });
      if (left === 0) break;
    }

    const exhausted = left > 0;
    if (exhausted) {
      unresolved += left;
      await prisma.pipelineEvent.create({
        data: {
          projectId,
          ...(runId ? { runId } : {}),
          stage: "repair",
          level: "warn",
          message: `Repair retry budget exhausted for ${v.ownerType}:${v.ownerId}`,
          payload: {
            validationId: v.id,
            ownerType: v.ownerType,
            ownerId: v.ownerId,
            failureClass: policy.failureClass,
            retryStrategy: policy.strategy,
            attemptNumber: lastAttempt,
            maxAttempts: policy.maxAttempts,
            fallbackActivated: usedFallback,
            rerouteStage: policy.rerouteStage,
            targetStage,
            retryBudgetExhausted: true,
            operatorInterventionRequired: policy.operatorInterventionAfterExhaustion,
          },
        },
      });
    }
    stageUnresolved[targetStage] = (stageUnresolved[targetStage] ?? 0) + left;
    stageAttempts[targetStage] = (stageAttempts[targetStage] ?? 0) + lastAttempt;
    stageFallbackUsed[targetStage] = (stageFallbackUsed[targetStage] ?? false) || usedFallback;
  }

  await prisma.$transaction(async (tx) => {
    for (const v of failed) {
      const stage = routeRepairStage(v);
      const policy = decideRetryPolicy(stage, v);
      const targetStage = policy.rerouteStage ?? policy.stage;
      await tx.validationResult.update({
        where: { id: v.id },
        data: {
          repairStage: targetStage,
          repairTriggered: true,
          suggestedRepair: `${trigger}:${policy.strategy}:${targetStage}`,
        },
      });
    }
  });

  return {
    triggeredCount: failed.length,
    byStage,
    attemptsByStage: stageAttempts,
    fallbackUsedByStage: stageFallbackUsed,
    unresolvedByStage: stageUnresolved,
    remainingFailures: unresolved,
  };
}
