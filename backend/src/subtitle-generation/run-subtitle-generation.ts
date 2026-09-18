import type { Asset, Scene } from "@prisma/client";
import { assetRootAbsolutePath } from "../config/env.js";
import { CoreMediaError, CoreMediaFailureCode } from "../core-media/core-media-errors.js";
import { allowEmptySubtitlePlanSyntheticCues } from "../core-media/core-media-policy.js";
import { emitBudgetEvent } from "../budget/budget-events.js";
import { getBudgetPolicy } from "../budget/budget-policy.js";
import { collectBudgetUsage, evaluateBudget } from "../budget/run-budget-check.js";
import { buildSceneCacheKey, stableHash } from "../lib/cache-key.js";
import { loadConfig } from "../lib/config.js";
import { prisma } from "../lib/prisma.js";
import type { SubtitleFailureClass } from "./provider-subtitle-generation.js";
import { generateSceneSubtitleTrack } from "./provider-subtitle-generation.js";
import { validateGeneratedSubtitle } from "./validate-subtitle-generation.js";

type SubtitleFailure = {
  sceneId: string;
  failureClass: SubtitleFailureClass;
  reason: string;
};

export type RunSubtitleGenerationResult = {
  sceneCount: number;
  assetCount: number;
  source: "heuristic";
  failures: SubtitleFailure[];
};

export type SubtitleRunOptions = {
  onlyFailedScenes?: boolean;
  runId?: string;
};
const SUBTITLE_PROVIDER = "heuristic";
const SUBTITLE_MODEL = "heuristic-vtt-v1";
const SUBTITLE_GENERATION_CONFIG_VERSION = "subtitle-v2";

function asObj(v: unknown): Record<string, unknown> | null {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

function coreFailureCodeFromSubtitleError(err: unknown): (typeof CoreMediaFailureCode)[keyof typeof CoreMediaFailureCode] {
  return err instanceof CoreMediaError ? err.code : CoreMediaFailureCode.PROVIDER_REQUEST;
}

function failureClassFromReason(reason: string): SubtitleFailureClass {
  const r = reason.toLowerCase();
  if (r.includes("motion")) return "motion_mismatch";
  if (r.includes("emotion")) return "low_emotional_clarity";
  if (r.includes("frame") || r.includes("timing")) return "framing_failure";
  if (r.includes("environment")) return "environment_drift";
  return "character_drift";
}

async function latestSubtitleTrack(sceneId: string): Promise<Asset | null> {
  return prisma.asset.findFirst({
    where: { ownerType: "scene", ownerId: sceneId, assetType: "subtitle_track" },
    orderBy: [{ version: "desc" }, { createdAt: "desc" }],
  });
}

async function findReusableReadySubtitleTrack(
  sceneId: string,
  cacheKey: string,
): Promise<Asset | null> {
  const rows = await prisma.asset.findMany({
    where: {
      ownerType: "scene",
      ownerId: sceneId,
      assetType: "subtitle_track",
      status: "ready",
    },
    orderBy: [{ version: "desc" }, { createdAt: "desc" }],
  });
  return (
    rows.find((a) => {
      const m = asObj(a.metadata);
      return m && typeof m.cacheKey === "string" && m.cacheKey === cacheKey;
    }) ?? null
  );
}

function subtitleLinesFromPlan(scene: Scene): string[] {
  const sp = asObj(scene.subtitlePlan);
  if (!sp) return [];
  const lines = sp.lines;
  if (Array.isArray(lines)) {
    return lines.filter((x): x is string => typeof x === "string");
  }
  const segments = sp.segments;
  if (Array.isArray(segments)) {
    return segments
      .map((s) => (asObj(s)?.text ?? null))
      .filter((x): x is string => typeof x === "string");
  }
  return [];
}

function retryHintForClass(scene: Scene, fc: SubtitleFailureClass): string {
  const motion = asObj(scene.motionPlan);
  const retryAware = asObj(motion?.retryAware);
  const byClass = asObj(retryAware?.byFailureClass);
  return byClass && typeof byClass[fc] === "string" ? byClass[fc] : "";
}

export async function runSubtitleGenerationForProject(
  projectId: string,
  options: SubtitleRunOptions = {},
): Promise<RunSubtitleGenerationResult> {
  const cfg = loadConfig();
  const maxRetries = Math.max(1, cfg.pipeline.maxSceneRetries);
  const outputRoot = assetRootAbsolutePath();
  const budgetPolicy = getBudgetPolicy();

  const project = await prisma.project.findUnique({
    where: { id: projectId },
    include: {
      seriesState: true,
      episodes: {
        orderBy: { partNumber: "asc" },
        include: { scenes: { orderBy: { sceneNumber: "asc" } } },
      },
    },
  });
  if (!project) throw new Error("Project not found");
  const continuityHash = stableHash(project.seriesState ?? null);
  const sceneIds = project.episodes.flatMap((ep) => ep.scenes.map((sc) => sc.id));
  const activeAudio = await prisma.sceneActiveAsset.findMany({
    where: { sceneId: { in: sceneIds }, assetType: "audio_mix" },
  });
  const activeAudioIds = [...new Set(activeAudio.map((x) => x.assetId))];
  const activeAudioAssets = activeAudioIds.length
    ? await prisma.asset.findMany({ where: { id: { in: activeAudioIds } } })
    : [];
  const activeAudioById = new Map(activeAudioAssets.map((a) => [a.id, a]));
  const activeAudioByScene = new Map<string, Asset>();
  for (const row of activeAudio) {
    const a = activeAudioById.get(row.assetId);
    if (a) activeAudioByScene.set(row.sceneId, a);
  }

  const failures: SubtitleFailure[] = [];
  let assetCount = 0;
  let sceneCount = 0;

  for (const ep of project.episodes) {
    for (const sc of ep.scenes) {
      sceneCount += 1;
      const lines = subtitleLinesFromPlan(sc);
      const ap = asObj(sc.audioPlan);
      const estimatedDurationSec =
        ap && typeof ap.estimatedDurationSec === "number" ? ap.estimatedDurationSec : 12;
      const language =
        (asObj(sc.subtitlePlan)?.language as string | undefined) ?? project.targetLanguage;

      if (options.onlyFailedScenes && sc.status !== "failed") continue;
      {
        const usage = await collectBudgetUsage(projectId, options.runId);
        const decision = evaluateBudget(usage, budgetPolicy, "subtitle_generation", sc.id);
        if (!decision.allow) {
          await emitBudgetEvent({
            projectId,
            runId: options.runId,
            stage: "subtitle_generation",
            message: "Scene blocked by budget policy",
            payload: {
              sceneId: sc.id,
              softWarnings: decision.softWarnings,
              hardStops: decision.hardStops,
              blockedScenes: decision.blockedScenes,
              attemptsThisRun: usage.attemptsThisRun,
            },
          });
          failures.push({
            sceneId: sc.id,
            failureClass: "framing_failure",
            reason: "Blocked by budget policy",
          });
          continue;
        }
      }
      if (lines.length === 0 && !allowEmptySubtitlePlanSyntheticCues()) {
        await prisma.scene.update({
          where: { id: sc.id },
          data: { status: "failed", retryCount: { increment: 1 } },
        });
        await prisma.pipelineEvent.create({
          data: {
            projectId,
            ...(options.runId ? { runId: options.runId } : {}),
            stage: "subtitle_generation",
            level: "error",
            message: "Subtitle generation blocked: no lines in subtitle plan",
            payload: {
              sceneId: sc.id,
              coreFailureCode: CoreMediaFailureCode.CONFIGURATION,
              failureType: "configuration_failure",
            },
          },
        });
        failures.push({
          sceneId: sc.id,
          failureClass: "framing_failure",
          reason: "Missing subtitle lines",
        });
        continue;
      }
      const motion = asObj(sc.motionPlan);
      const promptVersion =
        motion && typeof motion.promptVersion === "number" ? motion.promptVersion : null;
      const fallbackVariant =
        motion && typeof motion.fallbackVariant === "string" ? motion.fallbackVariant : null;
      const motionPlanHash = stableHash(sc.motionPlan ?? null);
      const audioPlanHash = stableHash(sc.audioPlan ?? null);
      const subtitlePlanHash = stableHash(sc.subtitlePlan ?? null);
      const upstreamActiveAssetHash = stableHash({
        uri: activeAudioByScene.get(sc.id)?.uri ?? null,
        metadata: activeAudioByScene.get(sc.id)?.metadata ?? null,
      });
      const cacheKey = buildSceneCacheKey({
        stageName: "subtitle_generation",
        sceneId: sc.id,
        provider: SUBTITLE_PROVIDER,
        model: SUBTITLE_MODEL,
        generationConfigVersion: SUBTITLE_GENERATION_CONFIG_VERSION,
        sceneImageMode: "",
        promptVersion,
        fallbackVariant,
        continuityHash,
        characterReferenceFingerprint: null,
        sceneImageReferenceMode: null,
        openAiImageRoute: null,
        motionPlanHash,
        audioPlanHash,
        subtitlePlanHash,
        upstreamActiveAssetHash,
      });
      if (!options.onlyFailedScenes) {
        const cached = await findReusableReadySubtitleTrack(sc.id, cacheKey);
        if (cached) {
          const validation = await validateGeneratedSubtitle({
            outputRoot,
            sceneId: sc.id,
            uri: cached.uri,
            metadata: asObj(cached.metadata) ?? {},
          });
          if (validation.ok) {
            await prisma.sceneActiveAsset.upsert({
              where: { sceneId_assetType: { sceneId: sc.id, assetType: "subtitle_track" } },
              create: { sceneId: sc.id, assetType: "subtitle_track", assetId: cached.id },
              update: { assetId: cached.id },
            });
            await prisma.pipelineEvent.create({
              data: {
                projectId,
                stage: "subtitle_generation",
                level: "info",
                message: "Subtitle cache hit reused",
                payload: {
                  cacheHit: true,
                  sceneId: sc.id,
                  assetType: "subtitle_track",
                  assetId: cached.id,
                  cacheKey,
                },
              },
            });
            continue;
          }
        }
      }

      await prisma.scene.update({ where: { id: sc.id }, data: { status: "generating" } });
      let success = false;
      let lastFailureClass: SubtitleFailureClass = "framing_failure";

      for (let attempt = 1; attempt <= maxRetries; attempt++) {
        const variant: "primary" | "fallback" = attempt === 1 ? "primary" : "fallback";
        const hint = retryHintForClass(sc, lastFailureClass);
        const attemptLines =
          variant === "primary" ? lines : [...lines, hint ? `[${hint}]` : "[subtitle retry]"];
        const prev = await latestSubtitleTrack(sc.id);
        const nextVersion = (prev?.version ?? 0) + 1;
        const previousAssetId = prev?.id ?? null;
        try {
          const out = await generateSceneSubtitleTrack({
            outputRoot,
            projectId,
            scene: sc,
            language,
            lines: attemptLines,
            estimatedDurationSec,
            attempt,
            variant,
          });
          const metadata: Record<string, unknown> = {
            sceneId: sc.id,
            cacheKey,
            stageName: "subtitle_generation",
            generationConfigVersion: SUBTITLE_GENERATION_CONFIG_VERSION,
            providerIdentity: SUBTITLE_PROVIDER,
            modelIdentity: SUBTITLE_MODEL,
            continuityHash,
            motionPlanHash,
            audioPlanHash,
            subtitlePlanHash,
            upstreamActiveAssetHash,
            promptVersion,
            fallbackVariant,
            generationSource: out.generationSource,
            generationModel: out.generationModel,
            generationAttempt: attempt,
            previousAssetId,
            failureClass: attempt === 1 ? null : lastFailureClass,
            usedVariant: variant,
            format: out.format,
            status: "ready",
            estimatedDurationSec,
            totalDurationSec: estimatedDurationSec,
            phase12Version: "12.3",
          };

          const validation = await validateGeneratedSubtitle({
            outputRoot,
            sceneId: sc.id,
            uri: out.uri,
            metadata,
          });
          if (!validation.ok) {
            lastFailureClass = failureClassFromReason(validation.failureReason ?? "validation");
            await prisma.asset.create({
              data: {
                ownerType: "scene",
                ownerId: sc.id,
                assetType: "subtitle_track",
                uri: out.uri,
                metadata: {
                  ...metadata,
                  status: "failed",
                  validationChecks: validation.checks,
                  validationFailure: validation.failureReason,
                  coreFailureCode: CoreMediaFailureCode.OUTPUT_VALIDATION,
                } as object,
                version: nextVersion,
                status: "failed",
                projectId,
              },
            });
            assetCount += 1;
            await prisma.pipelineEvent.create({
              data: {
                projectId,
                ...(options.runId ? { runId: options.runId } : {}),
                stage: "subtitle_generation",
                level: "error",
                message: "Subtitle output validation failed",
                payload: {
                  sceneId: sc.id,
                  coreFailureCode: CoreMediaFailureCode.OUTPUT_VALIDATION,
                  failureType: "output_validation_failure",
                  failureReason: validation.failureReason ?? "validation_failed",
                },
              },
            });
            continue;
          }

          await prisma.asset.updateMany({
            where: {
              ownerType: "scene",
              ownerId: sc.id,
              assetType: "subtitle_track",
              status: "ready",
            },
            data: { status: "superseded" },
          });

          const created = await prisma.asset.create({
            data: {
              ownerType: "scene",
              ownerId: sc.id,
              assetType: "subtitle_track",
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
              sceneId_assetType: {
                sceneId: sc.id,
                assetType: "subtitle_track",
              },
            },
            create: { sceneId: sc.id, assetType: "subtitle_track", assetId: created.id },
            update: { assetId: created.id },
          });
          success = true;
          break;
        } catch (err) {
          const reason = err instanceof Error ? err.message : "subtitle generation failed";
          const coreFailureCode = coreFailureCodeFromSubtitleError(err);
          lastFailureClass = failureClassFromReason(reason);
          const prevAttempt = await latestSubtitleTrack(sc.id);
          await prisma.asset.create({
            data: {
              ownerType: "scene",
              ownerId: sc.id,
              assetType: "subtitle_track",
              uri: `asset:///failed-subtitle/${sc.id}/attempt-${attempt}`,
              metadata: {
                sceneId: sc.id,
                generationAttempt: attempt,
                usedVariant: variant,
                failureClass: lastFailureClass,
                failureReason: reason,
                previousAssetId: prevAttempt?.id ?? null,
                status: "failed",
                coreFailureCode,
              } as object,
              version: (prevAttempt?.version ?? 0) + 1,
              status: "failed",
              projectId,
            },
          });
          assetCount += 1;
          await prisma.pipelineEvent.create({
            data: {
              projectId,
              ...(options.runId ? { runId: options.runId } : {}),
              stage: "subtitle_generation",
              level: "error",
              message: "Subtitle generation attempt failed",
              payload: {
                sceneId: sc.id,
                coreFailureCode,
                failureType: "provider_request_failure",
                failureReason: reason,
                attempt,
                variant,
              },
            },
          });
        }
      }

      if (!success) {
        await prisma.scene.update({
          where: { id: sc.id },
          data: { status: "failed", retryCount: { increment: 1 } },
        });
        failures.push({
          sceneId: sc.id,
          failureClass: lastFailureClass,
          reason: "All subtitle generation attempts failed",
        });
      }
    }
  }

  return { sceneCount, assetCount, source: "heuristic", failures };
}
