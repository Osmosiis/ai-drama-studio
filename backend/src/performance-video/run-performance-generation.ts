import { assetRootAbsolutePath, serverEnv } from "../config/env.js";
import { emitBudgetEvent } from "../budget/budget-events.js";
import { getBudgetPolicy } from "../budget/budget-policy.js";
import { collectBudgetUsage, evaluateBudget } from "../budget/run-budget-check.js";
import { stableHash } from "../lib/cache-key.js";
import { prisma } from "../lib/prisma.js";
import { buildPerformanceCharacterReferences } from "./performance-character-reference-builder.js";
import {
  buildPerformanceScenePlan,
  performancePlanHash,
} from "./performance-scene-planner.js";
import {
  PerformanceVideoError,
  PerformanceVideoFailureCode,
} from "./performance-video-errors.js";
import {
  generatePerformanceVideoClip,
  performanceProviderConfiguredForStrictRun,
} from "./provider-performance-video-generation.js";
import { parsePerformancePlan } from "./performance-shot-spec.js";
import { validatePerformanceClip } from "./validate-performance-clip.js";

const PERFORMANCE_CONFIG_VERSION = "performance-gen-v1";

function asObj(v: unknown): Record<string, unknown> | null {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

export type PerformanceFailure = {
  sceneId: string;
  reason: string;
  code?: string;
};

export type RunPerformanceGenerationResult = {
  sceneCount: number;
  assetCount: number;
  source: string;
  failures: PerformanceFailure[];
};

async function latestPerformanceVideo(sceneId: string) {
  return prisma.asset.findFirst({
    where: { ownerType: "scene", ownerId: sceneId, assetType: "scene_performance_video" },
    orderBy: [{ version: "desc" }, { createdAt: "desc" }],
  });
}

type AssetRow = NonNullable<Awaited<ReturnType<typeof prisma.asset.findFirst>>>;

function fixReusableReturn(
  rows: AssetRow[],
  cacheKey: string,
): AssetRow | null {
  return (
    rows.find((a) => {
      const m = asObj(a.metadata);
      return m && typeof m.cacheKey === "string" && m.cacheKey === cacheKey;
    }) ?? null
  );
}

async function findReusableReadyPerformance(sceneId: string, cacheKey: string): Promise<AssetRow | null> {
  const rows = await prisma.asset.findMany({
    where: {
      ownerType: "scene",
      ownerId: sceneId,
      assetType: "scene_performance_video",
      status: "ready",
    },
    orderBy: [{ version: "desc" }, { createdAt: "desc" }],
  });
  return fixReusableReturn(rows, cacheKey);
}

export async function runPerformanceGenerationForProject(
  projectId: string,
  options: { runId?: string; onlyFailedScenes?: boolean } = {},
): Promise<RunPerformanceGenerationResult> {
  const outputRoot = assetRootAbsolutePath();
  const budgetPolicy = getBudgetPolicy();
  const isProduction = serverEnv.NODE_ENV === "production";

  const project = await prisma.project.findUnique({
    where: { id: projectId },
    include: {
      blueprint: true,
      characters: true,
      locations: true,
      seriesState: true,
      episodes: {
        orderBy: { partNumber: "asc" },
        include: { scenes: { orderBy: { sceneNumber: "asc" } } },
      },
    },
  });
  if (!project) throw new Error("Project not found");
  if (project.outputPipeline !== "performance_video") {
    return { sceneCount: 0, assetCount: 0, source: "skipped_not_performance_pipeline", failures: [] };
  }

  if (
    isProduction &&
    serverEnv.PERFORMANCE_VIDEO_MODE === "strict" &&
    !performanceProviderConfiguredForStrictRun()
  ) {
    throw new PerformanceVideoError(
      "Performance video mode requires a working provider in production (e.g. PERFORMANCE_VIDEO_PROVIDER=openai with OPENAI_API_KEY). stub/off are not allowed.",
      PerformanceVideoFailureCode.PROVIDER_CONFIGURATION,
    );
  }

  const charCtx = await buildPerformanceCharacterReferences(projectId, project.characters);
  const continuityHash = stableHash(project.seriesState ?? null);

  const failures: PerformanceFailure[] = [];
  let assetCount = 0;
  let sceneCount = 0;

  const modelId = serverEnv.OPENAI_VIDEO_MODEL?.trim() || "sora-2";

  for (const ep of project.episodes) {
    for (const sc of ep.scenes) {
      sceneCount += 1;
      if (options.onlyFailedScenes && sc.status !== "failed") continue;

      const usage = await collectBudgetUsage(projectId, options.runId);
      const decision = evaluateBudget(usage, budgetPolicy, "performance_generation", sc.id);
      if (!decision.allow) {
        await emitBudgetEvent({
          projectId,
          runId: options.runId,
          stage: "performance_generation",
          message: "Scene blocked by budget policy",
          payload: {
            sceneId: sc.id,
            softWarnings: decision.softWarnings,
            hardStops: decision.hardStops,
            blockedScenes: decision.blockedScenes,
            attemptsThisRun: usage.attemptsThisRun,
          },
        });
        failures.push({ sceneId: sc.id, reason: "Blocked by budget policy" });
        continue;
      }

      let plan = parsePerformancePlan(sc.performancePlan);
      if (!plan) {
        plan = buildPerformanceScenePlan({
          scene: sc,
          sourceStory: project.sourceStory,
          characters: project.characters,
          locations: project.locations,
          blueprintTone: project.blueprint?.tone ?? null,
          performanceProfile: project.performanceProfile,
        });
        await prisma.scene.update({
          where: { id: sc.id },
          data: { performancePlan: plan as object },
        });
      }

      const planHash = performancePlanHash(plan);
      const cacheKey = stableHash({
        stageName: "performance_generation",
        sceneId: sc.id,
        provider: serverEnv.PERFORMANCE_VIDEO_PROVIDER,
        model: modelId,
        performanceConfigVersion: PERFORMANCE_CONFIG_VERSION,
        performancePlanHash: planHash,
        characterReferenceFingerprint: charCtx.fingerprint,
        targetLanguage: project.targetLanguage,
        outputPipeline: project.outputPipeline,
        continuityHash,
      });

      if (!options.onlyFailedScenes) {
        const cached = await findReusableReadyPerformance(sc.id, cacheKey);
        if (cached) {
          const abs =
            cached.uri.startsWith("asset:///") && outputRoot
              ? `${outputRoot}/${cached.uri.slice("asset:///".length)}`.replace(/\\/g, "/")
              : "";
          const val = abs
            ? await validatePerformanceClip({ absolutePath: abs })
            : { ok: false, checks: [], failureReason: "path_resolve" };
          if (val.ok) {
            await prisma.sceneActiveAsset.upsert({
              where: { sceneId_assetType: { sceneId: sc.id, assetType: "scene_performance_video" } },
              create: { sceneId: sc.id, assetType: "scene_performance_video", assetId: cached.id },
              update: { assetId: cached.id },
            });
            await prisma.pipelineEvent.create({
              data: {
                projectId,
                runId: options.runId ?? null,
                stage: "performance_generation",
                level: "info",
                message: "Performance video cache hit reused",
                payload: { sceneId: sc.id, assetId: cached.id, cacheKey },
              },
            });
            continue;
          }
        }
      }

      await prisma.scene.update({ where: { id: sc.id }, data: { status: "generating" } });

      const prev = await latestPerformanceVideo(sc.id);
      const nextVersion = (prev?.version ?? 0) + 1;
      const previousAssetId = prev?.id ?? null;

      try {
        const out = await generatePerformanceVideoClip({
          projectId,
          sceneId: sc.id,
          attempt: nextVersion,
          plan,
        });

        const validation = await validatePerformanceClip({ absolutePath: out.absolutePath });
        const metadata: Record<string, unknown> = {
          sceneId: sc.id,
          assetType: "scene_performance_video",
          cacheKey,
          stageName: "performance_generation",
          performanceConfigVersion: PERFORMANCE_CONFIG_VERSION,
          providerIdentity: out.provider,
          modelIdentity: out.generationModel,
          characterReferenceFingerprint: charCtx.fingerprint,
          performancePlanHash: planHash,
          generationSource: out.provider,
          generationModel: out.generationModel,
          generationAttempt: nextVersion,
          previousAssetId,
          bytes: out.bytes,
          status: "ready",
        };

        if (!validation.ok) {
          await prisma.asset.create({
            data: {
              ownerType: "scene",
              ownerId: sc.id,
              assetType: "scene_performance_video",
              uri: out.uri,
              metadata: {
                ...metadata,
                status: "failed",
                validationChecks: validation.checks,
                validationFailure: validation.failureReason,
              } as object,
              version: nextVersion,
              status: "failed",
              projectId,
            },
          });
          assetCount += 1;
          await prisma.scene.update({
            where: { id: sc.id },
            data: { status: "failed", retryCount: { increment: 1 } },
          });
          failures.push({
            sceneId: sc.id,
            reason: validation.failureReason ?? "performance_clip_invalid",
          });
          continue;
        }

        await prisma.asset.updateMany({
          where: {
            ownerType: "scene",
            ownerId: sc.id,
            assetType: "scene_performance_video",
            status: "ready",
          },
          data: { status: "superseded" },
        });

        const created = await prisma.asset.create({
          data: {
            ownerType: "scene",
            ownerId: sc.id,
            assetType: "scene_performance_video",
            uri: out.uri,
            metadata: { ...metadata, validationChecks: validation.checks } as object,
            version: nextVersion,
            status: "ready",
            projectId,
          },
        });
        assetCount += 1;
        await prisma.sceneActiveAsset.upsert({
          where: {
            sceneId_assetType: { sceneId: sc.id, assetType: "scene_performance_video" },
          },
          create: { sceneId: sc.id, assetType: "scene_performance_video", assetId: created.id },
          update: { assetId: created.id },
        });
      } catch (err) {
        const reason = err instanceof Error ? err.message : String(err);
        const code = err instanceof PerformanceVideoError ? err.code : undefined;
        await prisma.pipelineEvent.create({
          data: {
            projectId,
            runId: options.runId ?? null,
            stage: "performance_generation",
            level: "error",
            message: "Performance video generation failed",
            payload: { sceneId: sc.id, error: reason, code },
          },
        });
        await prisma.asset.create({
          data: {
            ownerType: "scene",
            ownerId: sc.id,
            assetType: "scene_performance_video",
            uri: `asset:///failed/${sc.id}/performance-${nextVersion}`,
            metadata: {
              sceneId: sc.id,
              failureReason: reason,
              failureCode: code,
              cacheKey,
              previousAssetId,
              status: "failed",
              stageName: "performance_generation",
            } as object,
            version: nextVersion,
            status: "failed",
            projectId,
          },
        });
        assetCount += 1;
        await prisma.scene.update({
          where: { id: sc.id },
          data: { status: "failed", retryCount: { increment: 1 } },
        });
        failures.push({ sceneId: sc.id, reason, code });
      }
    }
  }

  return {
    sceneCount,
    assetCount,
    source: serverEnv.PERFORMANCE_VIDEO_PROVIDER,
    failures,
  };
}
