import { resolve } from "node:path";
import { assetRootAbsolutePath, serverEnv } from "../config/env.js";
import { emitBudgetEvent } from "../budget/budget-events.js";
import { getBudgetPolicy, type BudgetPolicy } from "../budget/budget-policy.js";
import { collectBudgetUsage, evaluateBudget } from "../budget/run-budget-check.js";
import { PaidAttemptBlockedError, rejectPaidResult, runPaidAttempt } from "../budget/paid-attempts.js";
import { resolveAudioGenerationProvider } from "../providers/audio-generation-registry.js";
import {
  assertStartingImageProvider,
  ensureSceneStartingImage,
  sceneReferences,
  selectedImageProvider,
  type SceneStartingImage,
} from "./scene-starting-image.js";
import { stableHash } from "../lib/cache-key.js";
import { loadConfig } from "../lib/config.js";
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
  resolveVideoGenerationProvider,
  type VideoProviderResolution,
} from "../providers/video-generation-registry.js";
import {
  shouldRetryVideoProviderError,
  VIDEO_GENERATION_CAPABILITY,
  VideoProviderError,
  type VideoGenerationProvider,
  type VideoReferenceAsset,
} from "../providers/video-generation.js";
import {
  generatePerformanceVideoClip,
  performanceProviderConfiguredForStrictRun,
} from "./provider-performance-video-generation.js";
import { parsePerformancePlan } from "./performance-shot-spec.js";
import { validatePerformanceClip } from "./validate-performance-clip.js";

const PERFORMANCE_CONFIG_VERSION = "performance-gen-v1";
const PERFORMANCE_ASPECT_RATIO = "9:16";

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

export type RunPerformanceGenerationOptions = {
  runId?: string;
  onlyFailedScenes?: boolean;
  provider?: VideoGenerationProvider;
  fallbackProvider?: VideoGenerationProvider;
  providerResolver?: () => VideoProviderResolution;
  maxRetries?: number;
  budgetPolicy?: BudgetPolicy;
  isProductionOverride?: boolean;
  modeOverride?: "strict" | "report";
};

async function latestPerformanceVideo(sceneId: string) {
  return prisma.asset.findFirst({
    where: { ownerType: "scene", ownerId: sceneId, assetType: "scene_performance_video" },
    orderBy: [{ version: "desc" }, { createdAt: "desc" }],
  });
}

type AssetRow = NonNullable<Awaited<ReturnType<typeof prisma.asset.findFirst>>>;

function findMatchingReusableAsset(
  rows: AssetRow[],
  cacheKeys: string[],
): AssetRow | null {
  return (
    rows.find((a) => {
      const m = asObj(a.metadata);
      return (
        m &&
        ((typeof m.cacheKey === "string" && cacheKeys.includes(m.cacheKey)) ||
          (typeof m.routingCacheKey === "string" && cacheKeys.includes(m.routingCacheKey)))
      );
    }) ?? null
  );
}

async function findReusableReadyPerformance(
  sceneId: string,
  cacheKeys: string[],
): Promise<AssetRow | null> {
  const rows = await prisma.asset.findMany({
    where: {
      ownerType: "scene",
      ownerId: sceneId,
      assetType: "scene_performance_video",
      status: "ready",
    },
    orderBy: [{ version: "desc" }, { createdAt: "desc" }],
  });
  return findMatchingReusableAsset(rows, cacheKeys);
}

function extractFallbackReason(provenance: Record<string, unknown>): string | null {
  const routing = asObj(provenance.routing);
  const failure = asObj(routing?.primaryFailure);
  return typeof failure?.message === "string" ? failure.message : null;
}

export async function runPerformanceGenerationForProject(
  projectId: string,
  options: RunPerformanceGenerationOptions = {},
): Promise<RunPerformanceGenerationResult> {
  const cfg = loadConfig();
  const maxRetries = Math.max(1, options.maxRetries ?? serverEnv.PIPELINE_MAX_SCENE_RETRIES ?? cfg.pipeline.maxSceneRetries);
  const outputRoot = assetRootAbsolutePath();
  const budgetPolicy = options.budgetPolicy ?? getBudgetPolicy();
  const isProduction = options.isProductionOverride ?? serverEnv.NODE_ENV === "production";
  const videoMode = options.modeOverride ?? serverEnv.PERFORMANCE_VIDEO_MODE;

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
    return {
      sceneCount: 0,
      assetCount: 0,
      source: "skipped_not_performance_pipeline",
      failures: [],
    };
  }

  const providerResolution = options.providerResolver
    ? options.providerResolver()
    : resolveVideoGenerationProvider({
        configuredProvider:
          project.providerSelections &&
          typeof project.providerSelections === "object" &&
          !Array.isArray(project.providerSelections) &&
          typeof (project.providerSelections as Record<string, unknown>).video === "string"
            ? ((project.providerSelections as Record<string, unknown>).video as string)
            : project.providerSelections && typeof project.providerSelections === "object" && !Array.isArray(project.providerSelections)
              ? "off"
              : undefined,
        provider: options.provider,
        fallback: options.fallbackProvider,
        deferFallbackUntilFallbackVariant: maxRetries > 1,
      });

  if (
    isProduction &&
    videoMode === "strict" &&
    !performanceProviderConfiguredForStrictRun(providerResolution)
  ) {
    throw new PerformanceVideoError(
      "Performance video mode requires a configured performance video provider in production; disabled and stub providers are not allowed.",
      PerformanceVideoFailureCode.PROVIDER_CONFIGURATION,
    );
  }

  const charCtx = await buildPerformanceCharacterReferences(projectId, project.characters);
  const referenceImageAssets: VideoReferenceAsset[] = charCtx.portraits.map((p) => ({
    uri: p.uri,
    absolutePath: p.uri.startsWith("asset:///")
      ? resolve(outputRoot, p.uri.slice("asset:///".length))
      : undefined,
    identity: `${p.assetId}:v${p.version}`,
    characterId: p.characterId,
    characterName: p.name,
  }));
  const continuityHash = stableHash(project.seriesState ?? null);

  // Check everything that can be checked for free before the first paid request.
  const videoIsPaid = ["runway", "openai"].includes(providerResolution.identity.provider);
  const useStartingImage = videoIsPaid || selectedImageProvider(project.providerSelections) === "openai";
  if (useStartingImage) {
    assertStartingImageProvider(project.providerSelections);
    providerResolution.provider.validateConfiguration();
    const narration = (project.providerSelections as { narration?: string } | null)?.narration;
    if (narration === "elevenlabs") resolveAudioGenerationProvider({ configuredProvider: narration });
    for (const ep of project.episodes) {
      for (const sc of ep.scenes) await sceneReferences(projectId, sc, project.characters);
    }
  }

  const failures: PerformanceFailure[] = [];
  let assetCount = 0;
  let sceneCount = 0;
  let source = providerResolution.identity.provider;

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

      const sceneMotion = asObj(sc.motionPlan);
      const shotType =
        typeof sceneMotion?.shotType === "string" ? sceneMotion.shotType : undefined;
      const emotion =
        typeof sceneMotion?.emotionTag === "string" ? sceneMotion.emotionTag : undefined;

      const planHash = performancePlanHash(plan);
      let startingImage: SceneStartingImage | undefined;
      if (useStartingImage) {
        try {
          startingImage = await ensureSceneStartingImage({
            projectId,
            runId: options.runId,
            scene: sc,
            characters: project.characters,
            locations: project.locations,
            blueprintTone: project.blueprint?.tone ?? null,
            outputRoot,
          });
        } catch (err) {
          const reason = err instanceof Error ? err.message : String(err);
          await prisma.scene.update({
            where: { id: sc.id },
            data: { status: "failed", retryCount: { increment: 1 } },
          });
          await prisma.pipelineEvent.create({
            data: {
              projectId,
              runId: options.runId ?? null,
              stage: "performance_generation",
              level: "error",
              message: "Scene starting image failed",
              payload: { sceneId: sc.id, error: reason },
            },
          });
          failures.push({ sceneId: sc.id, reason });
          continue;
        }
      }
      const baseRequestIdentity = stableHash({
        sceneId: sc.id,
        prompt: plan.performancePrompt,
        duration: plan.targetDurationSec,
        aspectRatio: PERFORMANCE_ASPECT_RATIO,
        profile: plan.clipSpecVersion,
        motion: plan.actionBeats,
        camera: plan.cameraBeat,
        shotType: shotType ?? null,
        emotion: emotion ?? null,
        characterReferences: charCtx.fingerprint,
        startingImage: startingImage?.provenance.cacheKey ?? null,
        startingImageAsset: startingImage?.provenance.assetId ?? null,
        continuity: continuityHash,
      });

      const routingCacheKey = stableHash({
        stageName: "performance_generation",
        sceneId: sc.id,
        capability: VIDEO_GENERATION_CAPABILITY,
        routeFingerprint: providerResolution.routeFingerprint,
        provider: providerResolution.identity.provider,
        model: providerResolution.identity.model,
        providerConfigurationFingerprint:
          providerResolution.identity.configurationFingerprint ?? null,
        performanceConfigVersion: PERFORMANCE_CONFIG_VERSION,
        performancePlanHash: planHash,
        characterReferenceFingerprint: charCtx.fingerprint,
        targetLanguage: project.targetLanguage,
        outputPipeline: project.outputPipeline,
        continuityHash,
        requestIdentity: baseRequestIdentity,
      });

      if (!options.onlyFailedScenes) {
        const legacyEligibility = providerResolution.legacyVideoCache;
        const legacyCacheKey = legacyEligibility
          ? legacyEligibility.buildCacheKey({
              sceneId: sc.id,
              performanceConfigVersion: PERFORMANCE_CONFIG_VERSION,
              performancePlanHash: planHash,
              characterReferenceFingerprint: charCtx.fingerprint,
              targetLanguage: project.targetLanguage,
              outputPipeline: project.outputPipeline,
              continuityHash,
            })
          : null;

        const candidate = await findReusableReadyPerformance(sc.id, [
          routingCacheKey,
          ...(legacyCacheKey ? [legacyCacheKey] : []),
        ]);
        const cachedMetadata = candidate ? asObj(candidate.metadata) : null;
        const isLegacyMatch =
          Boolean(
            candidate &&
              legacyCacheKey &&
              (cachedMetadata?.cacheKey === legacyCacheKey ||
                cachedMetadata?.routingCacheKey === legacyCacheKey),
          );
        const cached =
          isLegacyMatch &&
          legacyEligibility &&
          (cachedMetadata?.providerIdentity !== legacyEligibility.provider ||
            cachedMetadata?.modelIdentity !== legacyEligibility.model)
            ? null
            : candidate;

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
              where: {
                sceneId_assetType: { sceneId: sc.id, assetType: "scene_performance_video" },
              },
              create: {
                sceneId: sc.id,
                assetType: "scene_performance_video",
                assetId: cached.id,
              },
              update: { assetId: cached.id },
            });
            await prisma.pipelineEvent.create({
              data: {
                projectId,
                runId: options.runId ?? null,
                stage: "performance_generation",
                level: "info",
                message: "Performance video cache hit reused",
                payload: {
                  sceneId: sc.id,
                  assetId: cached.id,
                  cacheKey: routingCacheKey,
                  cacheCompatibility: isLegacyMatch ? "legacy" : "current",
                },
              },
            });
            if (typeof cachedMetadata?.providerIdentity === "string") {
              source = cachedMetadata.providerIdentity;
            }
            continue;
          }
        }
      }

      await prisma.scene.update({ where: { id: sc.id }, data: { status: "generating" } });

      let success = false;
      let lastFailureReason = "Performance video generation failed";
      let lastFailureCode: string | undefined;

      for (let attempt = 1; attempt <= maxRetries; attempt++) {
        const variant: "primary" | "fallback" = attempt === 1 ? "primary" : "fallback";
        const attemptRequestIdentity = stableHash({
          baseRequestIdentity,
          variant,
        });
        const prev = await latestPerformanceVideo(sc.id);
        const nextVersion = (prev?.version ?? 0) + 1;
        const previousAssetId = prev?.id ?? null;

        try {
          const out = await runPaidAttempt(
            {
              projectId,
              scopeId: sc.id,
              capability: "video",
              provider: providerResolution.identity.provider,
              model: providerResolution.identity.model,
              requestKey: routingCacheKey,
            },
            (job) => generatePerformanceVideoClip({
            resumeProviderJobId: job.resumeProviderJobId,
            onJobSubmitted: job.onJobSubmitted,
            startingImage: startingImage?.frame,
            projectId,
            sceneId: sc.id,
            attempt: nextVersion,
            plan,
            runId: options.runId,
            provider: providerResolution.provider,
            variant,
            aspectRatio: PERFORMANCE_ASPECT_RATIO,
            shotType,
            emotion,
            referenceImageAssets,
            continuity: {
              characterIdentity: charCtx.fingerprint,
              fingerprint: continuityHash,
            },
            outputRoot,
          }),
          );

          const outputCacheKey =
            out.provider === providerResolution.identity.provider &&
            out.model === providerResolution.identity.model &&
            (out.configurationFingerprint ?? null) ===
              (providerResolution.identity.configurationFingerprint ?? null) &&
            variant === "primary"
              ? routingCacheKey
              : stableHash({
                  routingCacheKey,
                  actualProvider: out.provider,
                  actualModel: out.model,
                  actualConfigurationFingerprint: out.configurationFingerprint ?? null,
                  variant,
                });

          const fallbackReason = extractFallbackReason(out.provenance);
          const validation = await validatePerformanceClip({ absolutePath: out.absolutePath });
          const metadata: Record<string, unknown> = {
            sceneId: sc.id,
            assetType: "scene_performance_video",
            cacheKey: outputCacheKey,
            routingCacheKey,
            stageName: "performance_generation",
            performanceConfigVersion: PERFORMANCE_CONFIG_VERSION,
            providerIdentity: out.provider,
            modelIdentity: out.model,
            actualProducer: out.provider,
            capability: VIDEO_GENERATION_CAPABILITY,
            configurationFingerprint: out.configurationFingerprint ?? null,
            routeFingerprint: providerResolution.routeFingerprint,
            requestIdentity: attemptRequestIdentity,
            providerJobId: out.providerJobId ?? null,
            jobStatus: out.jobStatus,
            progress: out.progress ?? null,
            outputMetadata: out.outputMetadata ?? null,
            warnings: out.warnings,
            fallbackReason,
            provenance: out.provenance,
            characterReferenceFingerprint: charCtx.fingerprint,
            startingImage: startingImage?.provenance ?? null,
            performancePlanHash: planHash,
            generationSource: out.provider,
            generationModel: out.model,
            generationAttempt: attempt,
            usedVariant: variant,
            previousAssetId,
            bytes: out.bytes,
            status: "ready",
          };

          if (!validation.ok) {
            lastFailureReason = validation.failureReason ?? "performance_clip_invalid";
            lastFailureCode = PerformanceVideoFailureCode.OUTPUT_VALIDATION;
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
            await rejectPaidResult({ projectId, scopeId: sc.id, capability: "video" }, lastFailureReason);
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
            create: {
              sceneId: sc.id,
              assetType: "scene_performance_video",
              assetId: created.id,
            },
            update: { assetId: created.id },
          });
          source = out.provider;
          success = true;
          break;
        } catch (err) {
          if (err instanceof PaidAttemptBlockedError) {
            // Nothing was sent. Keep the reason from the request that was sent, if any.
            lastFailureReason = attempt === 1 ? err.message : `${lastFailureReason} ${err.message}`;
            lastFailureCode = lastFailureCode ?? err.code;
            break;
          }
          const reason = err instanceof Error ? err.message : String(err);
          const code =
            err instanceof PerformanceVideoError
              ? err.code
              : err instanceof VideoProviderError
                ? err.code
                : err && typeof err === "object" && "code" in err
                  ? String((err as { code: unknown }).code)
                  : undefined;
          lastFailureReason = reason;
          lastFailureCode = code;

          await prisma.pipelineEvent.create({
            data: {
              projectId,
              runId: options.runId ?? null,
              stage: "performance_generation",
              level: "error",
              message: "Performance video generation failed",
              payload: {
                sceneId: sc.id,
                error: reason,
                code,
                attempt,
                variant,
                providerFailure:
                  err instanceof VideoProviderError
                    ? {
                        code: err.code,
                        retryable: err.retryable,
                        provider: err.provider ?? null,
                        providerCode: err.providerCode ?? null,
                      }
                    : null,
              },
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
                modelIdentity: providerResolution.identity.model,
                cacheKey: routingCacheKey,
                routingCacheKey,
                routeFingerprint: providerResolution.routeFingerprint,
                requestIdentity: attemptRequestIdentity,
                generationAttempt: attempt,
                usedVariant: variant,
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

          if (!shouldRetryVideoProviderError(err)) break;
        }
      }

      if (!success) {
        await prisma.scene.update({
          where: { id: sc.id },
          data: { status: "failed", retryCount: { increment: 1 } },
        });
        failures.push({ sceneId: sc.id, reason: lastFailureReason, code: lastFailureCode });
      }
    }
  }

  return {
    sceneCount,
    assetCount,
    source,
    failures,
  };
}
