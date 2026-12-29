import type { Asset, Scene } from "@prisma/client";
import { voiceProfileMapForMetadata, resolveVoiceProfiles } from "../audio-performance/voice-profile-resolver.js";
import { assetRootAbsolutePath, serverEnv } from "../config/env.js";
import { CoreMediaError, CoreMediaFailureCode } from "../core-media/core-media-errors.js";
import { emitBudgetEvent } from "../budget/budget-events.js";
import { getBudgetPolicy } from "../budget/budget-policy.js";
import { collectBudgetUsage, evaluateBudget } from "../budget/run-budget-check.js";
import { PaidAttemptBlockedError, rejectPaidResult, runPaidAttempt } from "../budget/paid-attempts.js";
import { buildSceneCacheKey, stableHash } from "../lib/cache-key.js";
import { loadConfig } from "../lib/config.js";
import { prisma } from "../lib/prisma.js";
import type { AudioFailureClass } from "./provider-audio-generation.js";
import { generateSceneAudioMix } from "./provider-audio-generation.js";
import { validateGeneratedAudio } from "./validate-audio-generation.js";
import {
  resolveAudioGenerationProvider,
  type AudioProviderResolution,
} from "../providers/audio-generation-registry.js";
import type { SpeechGenerationProvider } from "../providers/audio-generation.js";
import type { EngineVoiceSelection } from "../providers/audio-generation.js";
import {
  AudioProviderError,
  shouldRetryAudioProviderError,
} from "../providers/audio-generation.js";

type AudioSceneFailure = {
  sceneId: string;
  failureClass: AudioFailureClass;
  reason: string;
};

export type RunAudioGenerationResult = {
  sceneCount: number;
  assetCount: number;
  source: string;
  failures: AudioSceneFailure[];
};

export type AudioRunOptions = {
  onlyFailedScenes?: boolean;
  runId?: string;
  providerResolver?: () => AudioProviderResolution;
  provider?: SpeechGenerationProvider;
};
const AUDIO_GENERATION_CONFIG_VERSION = "audio-v5-phase12";

function asObj(v: unknown): Record<string, unknown> | null {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

function engineVoiceSelection(
  resolved: ReturnType<typeof resolveVoiceProfiles>,
  selectedProvider: string,
  characterRoles: Map<string, string | null>,
): { narrator: EngineVoiceSelection; characters: EngineVoiceSelection[] } {
  const selectionFor = (
    profile: (typeof resolved.profiles)[number] | typeof resolved.narrator,
  ): EngineVoiceSelection => ({
    profile: {
      canonicalId: profile.characterId,
      displayName: profile.name,
      role: profile.characterId === "narrator" ? "narrator" : characterRoles.get(profile.characterId) ?? undefined,
      language: profile.language,
      paceBaseline: profile.paceBaseline,
      pitchBaseline: profile.pitchBaseline,
      styleTags: profile.styleTags,
    },
    ...(profile.provider === selectedProvider
      ? {
          selectedProviderMapping: {
            provider: profile.provider,
            providerVoiceId: profile.voiceId,
            model: profile.model,
            fallbackProviderVoiceIds: profile.fallbackVoiceIds,
          },
        }
      : {}),
  });
  return {
    narrator: selectionFor(resolved.narrator),
    characters: resolved.profiles.map(selectionFor),
  };
}

function coreFailureCodeFromAudioError(err: unknown): (typeof CoreMediaFailureCode)[keyof typeof CoreMediaFailureCode] {
  return err instanceof CoreMediaError ? err.code : CoreMediaFailureCode.PROVIDER_REQUEST;
}

function failureClassFromReason(reason: string): AudioFailureClass {
  const r = reason.toLowerCase();
  if (r.includes("motion")) return "motion_mismatch";
  if (r.includes("emotion")) return "low_emotional_clarity";
  if (r.includes("frame") || r.includes("prompt")) return "framing_failure";
  if (r.includes("environment")) return "environment_drift";
  return "character_drift";
}

async function latestAudioMix(sceneId: string): Promise<Asset | null> {
  return prisma.asset.findFirst({
    where: { ownerType: "scene", ownerId: sceneId, assetType: "audio_mix" },
    orderBy: [{ version: "desc" }, { createdAt: "desc" }],
  });
}

async function findReusableReadyAudioMix(sceneId: string, cacheKeys: string[]): Promise<Asset | null> {
  const rows = await prisma.asset.findMany({
    where: {
      ownerType: "scene",
      ownerId: sceneId,
      assetType: "audio_mix",
      status: "ready",
    },
    orderBy: [{ version: "desc" }, { createdAt: "desc" }],
  });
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

function retryHintForClass(scene: Scene, fc: AudioFailureClass): string {
  const motion = asObj(scene.motionPlan);
  const retryAware = asObj(motion?.retryAware);
  const byClass = asObj(retryAware?.byFailureClass);
  return byClass && typeof byClass[fc] === "string" ? byClass[fc] : "";
}

export async function runAudioGenerationForProject(
  projectId: string,
  options: AudioRunOptions = {},
): Promise<RunAudioGenerationResult> {
  const cfg = loadConfig();
  const maxRetries = Math.max(1, serverEnv.PIPELINE_MAX_SCENE_RETRIES ?? cfg.pipeline.maxSceneRetries);
  const outputRoot = assetRootAbsolutePath();
  const budgetPolicy = getBudgetPolicy();
  const project = await prisma.project.findUnique({
    where: { id: projectId },
    include: {
      characters: true,
      seriesState: true,
      episodes: {
        orderBy: { partNumber: "asc" },
        include: { scenes: { orderBy: { sceneNumber: "asc" } } },
      },
    },
  });
  if (!project) throw new Error("Project not found");
  const providerSelections =
    project.providerSelections && typeof project.providerSelections === "object" && !Array.isArray(project.providerSelections)
      ? (project.providerSelections as Record<string, unknown>)
      : {};
  const selectedNarrationProvider =
    typeof providerSelections.narration === "string"
      ? providerSelections.narration
      : project.providerSelections && typeof project.providerSelections === "object" && !Array.isArray(project.providerSelections)
        ? "off"
        : undefined;
  const providerResolution = options.provider
    ? { provider: options.provider, identity: options.provider.metadata.identity }
    : options.providerResolver
      ? options.providerResolver()
      : resolveAudioGenerationProvider({ configuredProvider: selectedNarrationProvider as "off" | "elevenlabs" | undefined });
  const provider = providerResolution.provider;
  const continuityHash = stableHash(project.seriesState ?? null);
  const sceneIds = project.episodes.flatMap((ep) => ep.scenes.map((sc) => sc.id));
  const activeSceneStills = await prisma.sceneActiveAsset.findMany({
    where: { sceneId: { in: sceneIds }, assetType: "scene_still" },
  });
  const activeStillAssetIds = [...new Set(activeSceneStills.map((x) => x.assetId))];
  const activeStillAssets = activeStillAssetIds.length
    ? await prisma.asset.findMany({ where: { id: { in: activeStillAssetIds } } })
    : [];
  const activeStillByScene = new Map<string, Asset>();
  const activeStillById = new Map(activeStillAssets.map((a) => [a.id, a]));
  for (const row of activeSceneStills) {
    const asset = activeStillById.get(row.assetId);
    if (asset) activeStillByScene.set(row.sceneId, asset);
  }

  const activePerfRows = await prisma.sceneActiveAsset.findMany({
    where: { sceneId: { in: sceneIds }, assetType: "scene_performance_video" },
  });
  const activePerfAssetIds = [...new Set(activePerfRows.map((x) => x.assetId))];
  const activePerfAssets = activePerfAssetIds.length
    ? await prisma.asset.findMany({ where: { id: { in: activePerfAssetIds } } })
    : [];
  const activePerfByScene = new Map<string, Asset>();
  const activePerfById = new Map(activePerfAssets.map((a) => [a.id, a]));
  for (const row of activePerfRows) {
    const asset = activePerfById.get(row.assetId);
    if (asset) activePerfByScene.set(row.sceneId, asset);
  }

  const voiceResolved = resolveVoiceProfiles(project.characters, project.targetLanguage);
  const voiceMap: Record<string, unknown> = {
    narrator: voiceResolved.narrator.voiceId,
    phase12: true,
    characters: voiceResolved.profiles.map((p) => ({
      name: p.name,
      role: project.characters.find((c) => c.id === p.characterId)?.role,
      voice: p.voiceId,
      provider: p.provider,
    })),
  };
  const voiceSelection = engineVoiceSelection(
    voiceResolved,
    providerResolution.identity.provider,
    new Map(project.characters.map((character) => [character.id, character.role])),
  );

  const failures: AudioSceneFailure[] = [];
  let assetCount = 0;
  let source = providerResolution.identity.provider;
  let sceneCount = 0;

  for (const ep of project.episodes) {
    for (const sc of ep.scenes) {
      sceneCount += 1;
      const audioPlan = asObj(sc.audioPlan);
      const narration =
        audioPlan && typeof audioPlan.narration === "string" ? audioPlan.narration : "";
      const dialogue =
        audioPlan && Array.isArray(audioPlan.dialogue)
          ? audioPlan.dialogue.filter((x): x is string => typeof x === "string")
          : [];
      const est =
        audioPlan && typeof audioPlan.estimatedDurationSec === "number"
          ? audioPlan.estimatedDurationSec
          : 12;
      if (!narration) {
        await prisma.scene.update({
          where: { id: sc.id },
          data: { status: "failed", retryCount: { increment: 1 } },
        });
        await prisma.pipelineEvent.create({
          data: {
            projectId,
            ...(options.runId ? { runId: options.runId } : {}),
            stage: "audio_generation",
            level: "error",
            message: "Audio generation blocked: missing narration",
            payload: {
              sceneId: sc.id,
              coreFailureCode: CoreMediaFailureCode.CONFIGURATION,
              failureType: "configuration_failure",
            },
          },
        });
        failures.push({
          sceneId: sc.id,
          failureClass: "low_emotional_clarity",
          reason: "Missing Phase 4 narration",
        });
        continue;
      }

      if (options.onlyFailedScenes && sc.status !== "failed") continue;
      {
        const usage = await collectBudgetUsage(projectId, options.runId);
        const decision = evaluateBudget(usage, budgetPolicy, "audio_generation", sc.id);
        if (!decision.allow) {
          await emitBudgetEvent({
            projectId,
            runId: options.runId,
            stage: "audio_generation",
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
      const motion = asObj(sc.motionPlan);
      const promptVersion =
        motion && typeof motion.promptVersion === "number" ? motion.promptVersion : null;
      const fallbackVariant =
        motion && typeof motion.fallbackVariant === "string" ? motion.fallbackVariant : null;
      const motionPlanHash = stableHash(sc.motionPlan ?? null);
      const audioPlanHash = stableHash({ plan: sc.audioPlan ?? null, voiceMap, voiceSelection });
       const legacyAudioPlanHash = stableHash(sc.audioPlan ?? null);
      const visualUpstream =
        project.outputPipeline === "performance_video"
          ? activePerfByScene.get(sc.id)
          : activeStillByScene.get(sc.id);
      const upstreamActiveAssetHash = stableHash({
        uri: visualUpstream?.uri ?? null,
        metadata: visualUpstream?.metadata ?? null,
        outputPipeline: project.outputPipeline,
      });
      const cacheKey = buildSceneCacheKey({
        stageName: "audio_generation",
        sceneId: sc.id,
        provider: providerResolution.identity.provider,
        model: providerResolution.identity.model,
        providerConfigurationFingerprint: providerResolution.identity.configurationFingerprint,
        generationConfigVersion: AUDIO_GENERATION_CONFIG_VERSION,
        sceneImageMode: "",
        promptVersion,
        fallbackVariant,
        continuityHash,
        characterReferenceFingerprint: null,
        sceneImageReferenceMode: null,
        providerRoute: null,
        motionPlanHash,
        audioPlanHash,
        subtitlePlanHash: null,
        upstreamActiveAssetHash,
      });
        if (!options.onlyFailedScenes) {
          const legacyEligibility = providerResolution.legacyAudioCache;
          const legacyCacheKey = legacyEligibility
            ? legacyEligibility.buildCacheKey({
             stageName: "audio_generation",
             sceneId: sc.id,
             continuityHash,
             motionPlanHash,
             fallbackVariant,
             promptVersion,
              audioPlanHash: legacyAudioPlanHash,
             upstreamActiveAssetHash,
            })
            : null;
          const candidate = await findReusableReadyAudioMix(sc.id, [
            cacheKey,
            ...(legacyCacheKey ? [legacyCacheKey] : []),
          ]);
          const cachedMetadata = candidate ? asObj(candidate.metadata) : null;
          const cached =
            candidate &&
            legacyCacheKey &&
            (cachedMetadata?.cacheKey === legacyCacheKey ||
              cachedMetadata?.routingCacheKey === legacyCacheKey) &&
            legacyEligibility &&
            (cachedMetadata.providerIdentity !== legacyEligibility.provider ||
              cachedMetadata.modelIdentity !== legacyEligibility.model)
              ? null
              : candidate;
        if (cached) {
          const validation = await validateGeneratedAudio({
            outputRoot,
            sceneId: sc.id,
            uri: cached.uri,
            metadata: asObj(cached.metadata) ?? {},
          });
          if (validation.ok) {
            await prisma.sceneActiveAsset.upsert({
              where: { sceneId_assetType: { sceneId: sc.id, assetType: "audio_mix" } },
              create: { sceneId: sc.id, assetType: "audio_mix", assetId: cached.id },
              update: { assetId: cached.id },
            });
            await prisma.pipelineEvent.create({
              data: {
                projectId,
                stage: "audio_generation",
                level: "info",
                message: "Audio cache hit reused",
                payload: {
                  cacheHit: true,
                  sceneId: sc.id,
                  assetType: "audio_mix",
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
      let lastFailureClass: AudioFailureClass = "low_emotional_clarity";
      let success = false;

      for (let attempt = 1; attempt <= maxRetries; attempt++) {
        const variant: "primary" | "fallback" = attempt === 1 ? "primary" : "fallback";
        // Retry hints are spoken aloud by a real voice, so never add them for a paid provider.
        const narrationAttempt =
          variant === "primary" || providerResolution.identity.provider === "elevenlabs"
            ? narration
            : `${narration} Retry tone hint: ${retryHintForClass(sc, lastFailureClass)}`;
        const prev = await latestAudioMix(sc.id);
        const nextVersion = (prev?.version ?? 0) + 1;
        const previousAssetId = prev?.id ?? null;
        try {
          const out = await runPaidAttempt(
            {
              projectId,
              scopeId: sc.id,
              capability: "narration",
              provider: providerResolution.identity.provider,
              model: providerResolution.identity.model,
              requestKey: cacheKey,
            },
            () => generateSceneAudioMix(provider, {
            outputRoot,
            projectId,
            scene: sc,
            text: narrationAttempt,
            dialogue,
            sourceLanguage:
              audioPlan && typeof audioPlan.sourceLanguage === "string"
                ? audioPlan.sourceLanguage
                : project.sourceLanguage,
            targetLanguage:
              audioPlan && typeof audioPlan.targetLanguage === "string"
                ? audioPlan.targetLanguage
                : project.targetLanguage,
            attempt,
            variant,
            voices: voiceSelection,
            narratorRole: "mixed",
            outputFormat: "wav",
            targetDurationSec: est,
            spokenScript:
              audioPlan && typeof audioPlan.spokenScript === "string"
                ? audioPlan.spokenScript
                : narrationAttempt,
            deliveryMarkup: asObj(audioPlan?.deliveryMarkup) ?? undefined,
            speechMarkup:
              typeof audioPlan?.speechMarkup === "string" ? audioPlan.speechMarkup : undefined,
            emotion:
              typeof audioPlan?.emotionTag === "string"
                ? audioPlan.emotionTag
                : typeof audioPlan?.beatEmotion === "string"
                  ? audioPlan.beatEmotion
                  : undefined,
            speakingStyle: Array.isArray(audioPlan?.speakingStyle)
              ? audioPlan.speakingStyle.filter((x): x is string => typeof x === "string")
              : (() => {
                  const segments = Array.isArray(audioPlan?.deliveryMarkup)
                    ? audioPlan.deliveryMarkup
                    : asObj(audioPlan?.deliveryMarkup)?.segments;
                  const pace = Array.isArray(segments)
                    ? asObj(segments[0])?.deliveryMarkup
                    : null;
                  return typeof asObj(pace)?.pace === "string" ? [asObj(pace)!.pace as string] : undefined;
                })(),
            speakingPace: (() => {
              const segments = asObj(audioPlan?.deliveryMarkup)?.segments;
              const delivery = Array.isArray(segments) ? asObj(segments[0])?.deliveryMarkup : null;
              const pace = asObj(delivery)?.pace;
              return pace === "slow" || pace === "medium" || pace === "fast" ? pace : undefined;
            })(),
            speakingRate:
              typeof audioPlan?.speakingRate === "number" ? audioPlan.speakingRate : undefined,
          }),
          );
          const outputCacheKey =
            out.provider === providerResolution.identity.provider &&
            out.model === providerResolution.identity.model
              ? cacheKey
              : stableHash({
                  baseCacheKey: cacheKey,
                  provider: out.provider,
                  model: out.model,
                  configurationFingerprint: out.configurationFingerprint ?? null,
                });

          const spokenScript =
            audioPlan && typeof audioPlan.spokenScript === "string"
              ? audioPlan.spokenScript
              : narrationAttempt;
          const layerFromPlan =
            audioPlan && typeof audioPlan.audioLayerPlan === "object"
              ? audioPlan.audioLayerPlan
              : null;

          const metadata: Record<string, unknown> = {
            sceneId: sc.id,
            cacheKey: outputCacheKey,
            routingCacheKey: cacheKey,
            stageName: "audio_generation",
            generationConfigVersion: AUDIO_GENERATION_CONFIG_VERSION,
            providerIdentity: out.provider,
            modelIdentity: out.model,
            providerConfigurationFingerprint: out.configurationFingerprint,
            continuityHash,
            motionPlanHash,
            audioPlanHash,
            upstreamActiveAssetHash,
            promptVersion,
            fallbackVariant,
            generationSource: out.generationSource,
            generationModel: out.generationModel,
            generationAttempt: attempt,
            estimatedDurationSec: est,
            narrationChars: narrationAttempt.length,
            dialogueCount: dialogue.length,
            previousAssetId,
            failureClass: attempt === 1 ? null : lastFailureClass,
            usedVariant: variant,
            format: out.format,
            durationSec: out.durationSec,
            timing: out.timing,
            voiceIdentity: out.voiceIdentity,
            warnings: out.warnings ?? [],
            cost: out.cost ?? null,
            providerJobId: out.providerJobId ?? null,
            providerProvenance: out.provenance ?? null,
            status: "ready",
            voiceProfileMap: voiceProfileMapForMetadata(voiceResolved),
            voiceMap,
            spokenScript,
            audioLayerPlan: layerFromPlan,
            soundtrackCue: audioPlan && typeof audioPlan.soundtrackCue === "object" ? audioPlan.soundtrackCue : null,
            ambientCue: audioPlan && typeof audioPlan.ambientCue === "object" ? audioPlan.ambientCue : null,
            phase12Version: "12.2",
          };
          source = out.provider;

          const validation = await validateGeneratedAudio({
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
                assetType: "audio_mix",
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
            await rejectPaidResult({ projectId, scopeId: sc.id, capability: "narration" }, validation.failureReason ?? "validation failed");
            await prisma.pipelineEvent.create({
              data: {
                projectId,
                ...(options.runId ? { runId: options.runId } : {}),
                stage: "audio_generation",
                level: "error",
                message: "Audio output validation failed",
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
              assetType: "audio_mix",
              status: "ready",
            },
            data: { status: "superseded" },
          });

          const created = await prisma.asset.create({
            data: {
              ownerType: "scene",
              ownerId: sc.id,
              assetType: "audio_mix",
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
                assetType: "audio_mix",
              },
            },
            create: { sceneId: sc.id, assetType: "audio_mix", assetId: created.id },
            update: { assetId: created.id },
          });
          success = true;
          break;
        } catch (err) {
          if (err instanceof PaidAttemptBlockedError) {
            await prisma.pipelineEvent.create({
              data: {
                projectId,
                ...(options.runId ? { runId: options.runId } : {}),
                stage: "audio_generation",
                level: "error",
                message: err.message,
                payload: { sceneId: sc.id },
              },
            });
            break;
          }
          const reason = err instanceof Error ? err.message : "audio generation failed";
          const coreFailureCode = coreFailureCodeFromAudioError(err);
          const providerFailure =
            err instanceof AudioProviderError
              ? {
                  code: err.code,
                  retryable: err.retryable,
                  provider: err.provider ?? null,
                  providerCode: err.providerCode ?? null,
                }
              : null;
          lastFailureClass = failureClassFromReason(reason);
          const prevAttempt = await latestAudioMix(sc.id);
          await prisma.asset.create({
            data: {
              ownerType: "scene",
              ownerId: sc.id,
              assetType: "audio_mix",
              uri: `asset:///failed-audio/${sc.id}/attempt-${attempt}`,
              metadata: {
                sceneId: sc.id,
                routingCacheKey: cacheKey,
                generationAttempt: attempt,
                usedVariant: variant,
                failureClass: lastFailureClass,
                failureReason: reason,
                previousAssetId: prevAttempt?.id ?? null,
                status: "failed",
                coreFailureCode,
                providerFailure,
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
              stage: "audio_generation",
              level: "error",
              message: "Audio generation attempt failed",
              payload: {
                sceneId: sc.id,
                coreFailureCode,
                failureType: "provider_request_failure",
                failureReason: reason,
                attempt,
                variant,
                providerFailure,
              },
            },
          });
          if (!shouldRetryAudioProviderError(err)) break;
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
          reason: "All audio generation attempts failed",
        });
      }
    }
  }

  return { sceneCount, assetCount, source, failures };
}
