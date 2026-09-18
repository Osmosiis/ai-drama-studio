import type { Asset, Scene } from "@prisma/client";
import { assetRootAbsolutePath, serverEnv } from "../config/env.js";
import { emitBudgetEvent } from "../budget/budget-events.js";
import { getBudgetPolicy } from "../budget/budget-policy.js";
import { collectBudgetUsage, evaluateBudget } from "../budget/run-budget-check.js";
import { buildSceneCacheKey, stableHash } from "../lib/cache-key.js";
import { loadConfig } from "../lib/config.js";
import { prisma } from "../lib/prisma.js";
import { MediaGenerationError, MediaFailureCode } from "./media-generation-errors.js";
import {
  portraitAbsolutePathsForOpenAi,
  resolveCharacterReferencePortraits,
} from "./character-reference-resolve.js";
import type { FailureClass } from "./provider-media-generation.js";
import {
  generateSceneVisual,
  getSceneVisualProviderIdentity,
} from "./provider-media-generation.js";
import { resolveSceneImageOpenAiRoute } from "./scene-image-openai-route.js";
import { validateGeneratedMedia } from "./validate-media-generation.js";

type SceneFailure = {
  sceneId: string;
  failureClass: FailureClass;
  reason: string;
};

export type RunMediaGenerationResult = {
  sceneCount: number;
  assetCount: number;
  /** Primary configured provider for this run (`auto` resolves from env). */
  source: "heuristic" | "openai" | "skipped_performance_pipeline";
  failures: SceneFailure[];
};

export type MediaRunOptions = {
  onlyFailedScenes?: boolean;
  runId?: string;
};
const MEDIA_GENERATION_CONFIG_VERSION = "media-v6-phase13-1";

function asObj(v: unknown): Record<string, unknown> | null {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

function failureClassFromMediaError(err: unknown): FailureClass {
  if (err instanceof MediaGenerationError) {
    if (err.code === MediaFailureCode.PROVIDER_CONFIGURATION) return "provider_configuration_failure";
    if (err.code === MediaFailureCode.PROVIDER_REQUEST) return "provider_request_failure";
    if (err.code === MediaFailureCode.PROVIDER_RESPONSE_VALIDATION) {
      return "provider_response_validation_failure";
    }
  }
  return failureClassFromReason(err instanceof Error ? err.message : "unknown");
}

function failureClassFromReason(reason: string): FailureClass {
  const r = reason.toLowerCase();
  if (r.includes("frame") || r.includes("transition")) return "framing_failure";
  if (r.includes("motion")) return "motion_mismatch";
  if (r.includes("environment") || r.includes("location")) return "environment_drift";
  if (r.includes("emotion")) return "low_emotional_clarity";
  return "character_drift";
}

function retryHintForClass(scene: Scene, fc: FailureClass): string {
  if (
    fc === "provider_configuration_failure" ||
    fc === "provider_request_failure" ||
    fc === "provider_response_validation_failure"
  ) {
    return "";
  }
  const motion = asObj(scene.motionPlan);
  const retryAware = asObj(motion?.retryAware);
  const byClass = asObj(retryAware?.byFailureClass);
  const hint = byClass && typeof byClass[fc] === "string" ? byClass[fc] : "";
  return hint;
}

async function latestSceneStill(sceneId: string): Promise<Asset | null> {
  return prisma.asset.findFirst({
    where: { ownerType: "scene", ownerId: sceneId, assetType: "scene_still" },
    orderBy: [{ version: "desc" }, { createdAt: "desc" }],
  });
}

async function findReusableReadySceneStill(sceneId: string, cacheKey: string): Promise<Asset | null> {
  const rows = await prisma.asset.findMany({
    where: {
      ownerType: "scene",
      ownerId: sceneId,
      assetType: "scene_still",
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

export async function runMediaGenerationForProject(
  projectId: string,
  options: MediaRunOptions = {},
): Promise<RunMediaGenerationResult> {
  const cfg = loadConfig();
  const maxRetries = Math.max(1, cfg.pipeline.maxSceneRetries);
  const outputRoot = assetRootAbsolutePath();
  const budgetPolicy = getBudgetPolicy();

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
  if (!project.episodes.length) throw new Error("No episodes/scenes found");
  const continuityHash = stableHash(project.seriesState ?? null);

  const characterRefResolve = await resolveCharacterReferencePortraits(projectId, project.characters);
  if (characterRefResolve.hasReferenceGaps && serverEnv.CHARACTER_CONSISTENCY_MODE === "warn") {
    await prisma.pipelineEvent.create({
      data: {
        projectId,
        runId: options.runId ?? null,
        stage: "media_generation",
        level: "warn",
        message: "Character portrait reference gaps (listed asset ids missing or not ready)",
        payload: {
          unresolved: characterRefResolve.unresolved,
          fingerprint: characterRefResolve.fingerprint,
        },
      },
    });
  }
  if (characterRefResolve.hasReferenceGaps && serverEnv.CHARACTER_CONSISTENCY_MODE === "strict") {
    await prisma.pipelineEvent.create({
      data: {
        projectId,
        runId: options.runId ?? null,
        stage: "media_generation",
        level: "error",
        message: "Character consistency strict mode: unresolved portrait references",
        payload: {
          unresolved: characterRefResolve.unresolved,
          mediaFailureCode: MediaFailureCode.PROVIDER_CONFIGURATION,
        },
      },
    });
    throw new MediaGenerationError(
      `CHARACTER_CONSISTENCY_MODE=strict: unresolved character_portrait ids — ${JSON.stringify(characterRefResolve.unresolved)}`,
      MediaFailureCode.PROVIDER_CONFIGURATION,
    );
  }

  if (project.outputPipeline === "performance_video") {
    await prisma.pipelineEvent.create({
      data: {
        projectId,
        runId: options.runId ?? null,
        stage: "media_generation",
        level: "info",
        message: "Skipping scene_still generation (performance_video pipeline — portraits only via references)",
        payload: { outputPipeline: project.outputPipeline },
      },
    });
    return {
      sceneCount: project.episodes.reduce((n, e) => n + e.scenes.length, 0),
      assetCount: 0,
      source: "skipped_performance_pipeline",
      failures: [],
    };
  }

  let providerIdentity: ReturnType<typeof getSceneVisualProviderIdentity>;
  try {
    providerIdentity = getSceneVisualProviderIdentity();
  } catch (err) {
    await prisma.pipelineEvent.create({
      data: {
        projectId,
        runId: options.runId ?? null,
        stage: "media_generation",
        level: "error",
        message:
          err instanceof MediaGenerationError
            ? `Media configuration: ${err.code}`
            : "Media generation configuration invalid",
        payload: {
          mediaFailureCode: err instanceof MediaGenerationError ? err.code : undefined,
          error: err instanceof Error ? err.message : String(err),
        },
      },
    });
    throw err;
  }

  let openAiRoutePlan: ReturnType<typeof resolveSceneImageOpenAiRoute> = null;
  try {
    if (providerIdentity.provider === "openai") {
      openAiRoutePlan = resolveSceneImageOpenAiRoute({
        provider: providerIdentity.provider,
        resolvedPortraitCount: characterRefResolve.portraits.length,
      });
    }
  } catch (err) {
    await prisma.pipelineEvent.create({
      data: {
        projectId,
        runId: options.runId ?? null,
        stage: "media_generation",
        level: "error",
        message:
          err instanceof MediaGenerationError
            ? `Media configuration: ${err.code}`
            : "Scene image reference routing invalid",
        payload: {
          mediaFailureCode: err instanceof MediaGenerationError ? err.code : undefined,
          error: err instanceof Error ? err.message : String(err),
        },
      },
    });
    throw err;
  }

  const failures: SceneFailure[] = [];
  let assetCount = 0;
  let sceneCount = 0;
  const { provider: configuredProvider } = providerIdentity;

  const openAiEditPaths =
    providerIdentity.provider === "openai" && openAiRoutePlan?.route === "edits"
      ? portraitAbsolutePathsForOpenAi(outputRoot, characterRefResolve.portraits)
      : undefined;
  if (openAiRoutePlan?.route === "edits" && (!openAiEditPaths || openAiEditPaths.length === 0)) {
    await prisma.pipelineEvent.create({
      data: {
        projectId,
        runId: options.runId ?? null,
        stage: "media_generation",
        level: "error",
        message: "Image-conditioned OpenAI route requires readable portrait files on disk",
        payload: { mediaFailureCode: MediaFailureCode.PROVIDER_CONFIGURATION },
      },
    });
    throw new MediaGenerationError(
      "SCENE_IMAGE_REFERENCE_MODE requires /v1/images/edits but no readable reference PNGs were found under ASSET_ROOT",
      MediaFailureCode.PROVIDER_CONFIGURATION,
    );
  }

  for (const ep of project.episodes) {
    for (const sc of ep.scenes) {
      sceneCount += 1;
      const prompt = sc.prompt?.trim() ?? "";
      const fallback = sc.fallbackPrompt?.trim() ?? "";
      const motion = asObj(sc.motionPlan);
      if (!prompt || !fallback || !motion) {
        await prisma.scene.update({
          where: { id: sc.id },
          data: { status: "failed", retryCount: { increment: 1 } },
        });
        failures.push({
          sceneId: sc.id,
          failureClass: "framing_failure",
          reason: "Missing Phase 5 prompt package",
        });
        continue;
      }

      const promptVersion = typeof motion.promptVersion === "number" ? motion.promptVersion : null;
      const fallbackVariant =
        typeof motion.fallbackVariant === "string" ? motion.fallbackVariant : null;
      const motionPlanHash = stableHash(sc.motionPlan ?? null);
      const MEDIA_PROVIDER = providerIdentity.provider;
      const MEDIA_MODEL =
        MEDIA_PROVIDER === "openai" && openAiRoutePlan
          ? openAiRoutePlan.effectiveModel
          : providerIdentity.model;
      const cacheKey = buildSceneCacheKey({
        stageName: "media_generation",
        sceneId: sc.id,
        provider: MEDIA_PROVIDER,
        model: MEDIA_MODEL,
        generationConfigVersion: MEDIA_GENERATION_CONFIG_VERSION,
        sceneImageMode: serverEnv.SCENE_IMAGE_MODE,
        promptVersion,
        fallbackVariant,
        continuityHash,
        characterReferenceFingerprint: characterRefResolve.fingerprint,
        sceneImageReferenceMode: MEDIA_PROVIDER === "openai" ? serverEnv.SCENE_IMAGE_REFERENCE_MODE : null,
        openAiImageRoute: openAiRoutePlan?.route ?? null,
        motionPlanHash,
        audioPlanHash: null,
        subtitlePlanHash: null,
        upstreamActiveAssetHash: null,
      });
      if (options.onlyFailedScenes && sc.status !== "failed") continue;
      {
        const usage = await collectBudgetUsage(projectId, options.runId);
        const decision = evaluateBudget(usage, budgetPolicy, "media_generation", sc.id);
        if (!decision.allow) {
          await emitBudgetEvent({
            projectId,
            runId: options.runId,
            stage: "media_generation",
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
      if (!options.onlyFailedScenes) {
        const cached = await findReusableReadySceneStill(sc.id, cacheKey);
        if (cached) {
          const validation = await validateGeneratedMedia({
            outputRoot,
            sceneId: sc.id,
            uri: cached.uri,
            metadata: asObj(cached.metadata) ?? {},
          });
          if (validation.ok) {
            await prisma.sceneActiveAsset.upsert({
              where: { sceneId_assetType: { sceneId: sc.id, assetType: "scene_still" } },
              create: { sceneId: sc.id, assetType: "scene_still", assetId: cached.id },
              update: { assetId: cached.id },
            });
            await prisma.pipelineEvent.create({
              data: {
                projectId,
                stage: "media_generation",
                level: "info",
                message: "Media cache hit reused",
                payload: {
                  cacheHit: true,
                  sceneId: sc.id,
                  assetType: "scene_still",
                  assetId: cached.id,
                  cacheKey,
                  modelIdentity: MEDIA_MODEL,
                  providerIdentity: MEDIA_PROVIDER,
                },
              },
            });
            continue;
          }
        }
      }

      await prisma.scene.update({ where: { id: sc.id }, data: { status: "generating" } });

      let lastFailureClass: FailureClass = "framing_failure";
      let success = false;
      for (let attempt = 1; attempt <= maxRetries; attempt++) {
        const variant: "primary" | "fallback" = attempt === 1 ? "primary" : "fallback";
        const activePrompt =
          variant === "primary"
            ? prompt
            : `${fallback} Retry hint: ${retryHintForClass(sc, lastFailureClass)}`;
        const prev = await latestSceneStill(sc.id);
        const nextVersion = (prev?.version ?? 0) + 1;
        const previousAssetId = prev?.id ?? null;

        try {
          const out = await generateSceneVisual({
            projectId,
            scene: sc,
            prompt: activePrompt,
            variant,
            attempt,
            outputRoot,
            continuity: {
              blueprintTone: project.blueprint?.tone ?? null,
              characters: project.characters.map((c) => ({
                name: c.name,
                role: c.role,
                ageRange: c.ageRange,
                appearanceTraits: c.appearanceTraits,
                wardrobeTraits: c.wardrobeTraits,
              })),
              locations: project.locations.map((l) => ({
                name: l.name,
                description: l.description,
                visualTraits: l.visualTraits,
              })),
            },
            characterReferenceContext: {
              fingerprint: characterRefResolve.fingerprint,
              portraits: characterRefResolve.portraits,
            },
            openAiRoutePlan,
            referenceImageAbsolutePaths: openAiEditPaths,
          });

          const metadata: Record<string, unknown> = {
            sceneId: sc.id,
            assetType: "scene_still",
            cacheKey,
            stageName: "media_generation",
            generationConfigVersion: MEDIA_GENERATION_CONFIG_VERSION,
            providerIdentity: MEDIA_PROVIDER,
            modelIdentity: MEDIA_MODEL,
            continuityHash,
            characterReferenceFingerprint: characterRefResolve.fingerprint,
            characterReferencePortraitCount: characterRefResolve.portraits.length,
            characterReferenceUnresolvedCount: characterRefResolve.unresolved.length,
            characterConsistencyStatus: characterRefResolve.hasReferenceGaps ? "reference_gaps" : "ok",
            sceneImageReferenceMode: serverEnv.SCENE_IMAGE_REFERENCE_MODE,
            openAiImageRoute: openAiRoutePlan?.route ?? null,
            referenceImageCountForApi: openAiEditPaths?.length ?? 0,
            imageApiRoute: out.imageApiRoute,
            motionPlanHash,
            promptVersion,
            fallbackVariant,
            generationSource: out.generationSource,
            generationModel: out.generationModel,
            generationAttempt: attempt,
            previousAssetId,
            failureClass: attempt === 1 ? null : lastFailureClass,
            usedVariant: variant,
            width: out.width,
            height: out.height,
            format: out.format,
            status: "ready",
          };

          const validation = await validateGeneratedMedia({
            outputRoot,
            sceneId: sc.id,
            uri: out.uri,
            metadata,
          });
          if (!validation.ok) {
            lastFailureClass =
              out.generationSource === "openai"
                ? "provider_response_validation_failure"
                : failureClassFromReason(validation.failureReason ?? "validation");
            const failed = await prisma.asset.create({
              data: {
                ownerType: "scene",
                ownerId: sc.id,
                assetType: "scene_still",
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
            await prisma.validationResult.create({
              data: {
                ownerType: "scene",
                ownerId: sc.id,
                checks: validation.checks as object,
                score: 0.0,
                passFail: "fail",
                failureReason:
                  out.generationSource === "openai"
                    ? `provider_response_validation_failure: ${validation.failureReason ?? "validation failed"}`
                    : (validation.failureReason ?? "validation failed"),
                failureType: "asset_validation_failure",
                suggestedRepair:
                  out.generationSource === "openai"
                    ? "Re-run media_generation; OpenAI image failed raster validation (strict mode — no SVG substitute)"
                    : `Use fallback for ${lastFailureClass}`,
                projectId,
              },
            });
            // keep reference in history chain
            await prisma.asset.update({
              where: { id: failed.id },
              data: { metadata: { ...(failed.metadata as object), previousAssetId } as object },
            });
            continue;
          }

          await prisma.asset.updateMany({
            where: {
              ownerType: "scene",
              ownerId: sc.id,
              assetType: "scene_still",
              status: "ready",
            },
            data: { status: "superseded" },
          });

          const created = await prisma.asset.create({
            data: {
              ownerType: "scene",
              ownerId: sc.id,
              assetType: "scene_still",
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
                assetType: "scene_still",
              },
            },
            create: {
              sceneId: sc.id,
              assetType: "scene_still",
              assetId: created.id,
            },
            update: {
              assetId: created.id,
            },
          });
          success = true;
          break;
        } catch (err) {
          const reason = err instanceof Error ? err.message : "generation failed";
          lastFailureClass = failureClassFromMediaError(err);
          await prisma.pipelineEvent.create({
            data: {
              projectId,
              runId: options.runId ?? null,
              stage: "media_generation",
              level: "error",
              message:
                err instanceof MediaGenerationError
                  ? `Media generation: ${err.code}`
                  : "Media generation attempt failed",
              payload: {
                sceneId: sc.id,
                attempt,
                variant,
                mediaFailureCode: err instanceof MediaGenerationError ? err.code : undefined,
                failureClass: lastFailureClass,
                error: reason,
              },
            },
          });
          const prevAttempt = await latestSceneStill(sc.id);
          const version = (prevAttempt?.version ?? 0) + 1;
          await prisma.asset.create({
            data: {
              ownerType: "scene",
              ownerId: sc.id,
              assetType: "scene_still",
              uri: `asset:///failed/${sc.id}/attempt-${attempt}`,
              metadata: {
                sceneId: sc.id,
                generationAttempt: attempt,
                usedVariant: variant,
                failureClass: lastFailureClass,
                failureReason: reason,
                mediaFailureCode: err instanceof MediaGenerationError ? err.code : undefined,
                previousAssetId: prevAttempt?.id ?? null,
                status: "failed",
                stageName: "media_generation",
              } as object,
              version,
              status: "failed",
              projectId,
            },
          });
          assetCount += 1;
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
          reason: `All media generation attempts failed (${lastFailureClass})`,
        });
      }
    }
  }

  return {
    sceneCount,
    assetCount,
    source: configuredProvider === "openai" ? "openai" : "heuristic",
    failures,
  };
}
