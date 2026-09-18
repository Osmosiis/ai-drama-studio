import type { Asset } from "@prisma/client";
import { assetRootAbsolutePath } from "../config/env.js";
import { CoreMediaFailureCode, coreFailureCodeFromUnknown } from "../core-media/core-media-errors.js";
import { emitBudgetEvent } from "../budget/budget-events.js";
import { getBudgetPolicy } from "../budget/budget-policy.js";
import { collectBudgetUsage, evaluateBudget } from "../budget/run-budget-check.js";
import { stableHash } from "../lib/cache-key.js";
import { prisma } from "../lib/prisma.js";
import { buildSceneRenderPlan, buildSceneRenderPlanForPerformance } from "./build-scene-render-plan.js";
import { concatEpisode } from "./concat-episode.js";
import { loadReusableSceneMixedAudio } from "./scene-mixed-audio.js";
import { renderSceneSegment } from "./render-scene-segment.js";
import { validateRenderedVideo } from "./validate-rendered-video.js";

export type RunAssemblyResult = {
  episodeCount: number;
  assetCount: number;
  source: "ffmpeg";
  failures: {
    episodeId: string;
    reason: string;
    failedSceneIds?: string[];
    coreFailureCode?: string;
  }[];
};

function typedFailure(
  kind:
    | "segment_render_failure"
    | "segment_validation_failure"
    | "concat_graph_failure"
    | "final_output_validation_failure",
  detail: string,
) {
  return `${kind}:${detail}`;
}

async function persistAssemblyCheckpoint(
  runId: string | undefined,
  episodeId: string,
  patch: Record<string, unknown>,
) {
  if (!runId) return;
  const run = await prisma.pipelineRun.findUnique({ where: { id: runId } });
  if (!run) return;
  const base =
    run.checkpoint && typeof run.checkpoint === "object" && !Array.isArray(run.checkpoint)
      ? ({ ...(run.checkpoint as Record<string, unknown>) } as Record<string, unknown>)
      : {};
  const prevAssembly =
    base.assembly && typeof base.assembly === "object" && !Array.isArray(base.assembly)
      ? (base.assembly as Record<string, unknown>)
      : {};
  await prisma.pipelineRun.update({
    where: { id: runId },
    data: {
      checkpoint: {
        ...base,
        lastPersistedAt: new Date().toISOString(),
        assembly: {
          ...prevAssembly,
          episodeId,
          ...patch,
        },
      } as object,
    },
  });
}

function asObj(v: unknown): Record<string, unknown> | null {
  return v && typeof v === "object" && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : null;
}

async function findSceneAsset(
  sceneId: string,
  assetType: "scene_still" | "scene_performance_video" | "audio_mix" | "subtitle_track",
) {
  const ptr = await prisma.sceneActiveAsset.findUnique({
    where: { sceneId_assetType: { sceneId, assetType } },
  });
  if (!ptr) return null;
  return prisma.asset.findUnique({ where: { id: ptr.assetId } });
}

async function findReusableSceneSegment(sceneId: string, cacheKey: string): Promise<Asset | null> {
  const rows = await prisma.asset.findMany({
    where: {
      ownerType: "scene",
      ownerId: sceneId,
      assetType: "scene_video",
      status: "ready",
    },
    orderBy: [{ version: "desc" }, { createdAt: "desc" }],
  });
  return (
    rows.find((r) => {
      const m = asObj(r.metadata);
      return m && m.stageName === "assembly" && m.segmentCacheKey === cacheKey;
    }) ?? null
  );
}

async function latestSceneVideo(sceneId: string) {
  return prisma.asset.findFirst({
    where: { ownerType: "scene", ownerId: sceneId, assetType: "scene_video" },
    orderBy: [{ version: "desc" }, { createdAt: "desc" }],
  });
}

export async function runRealAssemblyForProject(
  projectId: string,
  options: { runId?: string } = {},
): Promise<RunAssemblyResult> {
  const outputRoot = assetRootAbsolutePath();
  const policy = getBudgetPolicy();
  const project = await prisma.project.findUnique({
    where: { id: projectId },
    include: {
      episodes: {
        orderBy: { partNumber: "asc" },
        include: { scenes: { orderBy: { sceneNumber: "asc" } } },
      },
    },
  });
  if (!project) throw new Error("Project not found");

  let assetCount = 0;
  const failures: RunAssemblyResult["failures"] = [];

  for (const ep of project.episodes) {
    await persistAssemblyCheckpoint(options.runId, ep.id, {
      phase: "segment_rendering",
      completedSegmentSceneIds: [],
      failedSegmentSceneIds: [],
      concatStarted: false,
      finalOutputAttempted: false,
    });
    const sceneSegments: { sceneId: string; absPath: string; assetId: string }[] = [];
    const failedSceneIds: string[] = [];
    const failedSceneReasons = new Map<string, string>();

    for (const sc of ep.scenes) {
      const usage = await collectBudgetUsage(projectId, options.runId);
      const budget = evaluateBudget(usage, policy, "assembly", sc.id);
      if (!budget.allow) {
        failedSceneIds.push(sc.id);
        failedSceneReasons.set(sc.id, "blocked_by_budget_policy");
        await emitBudgetEvent({
          projectId,
          runId: options.runId,
          stage: "assembly",
          message: "Scene segment render blocked by budget policy",
          payload: {
            sceneId: sc.id,
            hardStops: budget.hardStops,
            softWarnings: budget.softWarnings,
            blockedScenes: budget.blockedScenes,
          },
        });
        continue;
      }

      const visualType =
        project.outputPipeline === "performance_video" ? "scene_performance_video" : "scene_still";
      const [visual, audio, subtitle] = await Promise.all([
        findSceneAsset(sc.id, visualType),
        findSceneAsset(sc.id, "audio_mix"),
        findSceneAsset(sc.id, "subtitle_track"),
      ]);
      if (!visual || !audio || !subtitle) {
        failedSceneIds.push(sc.id);
        failedSceneReasons.set(sc.id, "missing_active_input_asset");
        continue;
      }

      const plan =
        project.outputPipeline === "performance_video"
          ? buildSceneRenderPlanForPerformance({
              outputRoot,
              scene: sc,
              performanceVideoAsset: visual,
              audioAsset: audio,
              subtitleAsset: subtitle,
            })
          : buildSceneRenderPlan({
              outputRoot,
              scene: sc,
              stillAsset: visual,
              audioAsset: audio,
              subtitleAsset: subtitle,
            });
      const reusable = await findReusableSceneSegment(sc.id, plan.cacheKey);
      if (reusable) {
        const rel = reusable.uri.startsWith("asset:///")
          ? reusable.uri.slice("asset:///".length)
          : null;
        if (rel) {
          const abs = `${outputRoot}/${rel}`.replace(/\\/g, "/");
          const valid = await validateRenderedVideo({
            absolutePath: abs,
            expectedWidth: 1080,
            expectedHeight: 1920,
          });
          if (valid.ok) {
            sceneSegments.push({ sceneId: sc.id, absPath: abs, assetId: reusable.id });
            await prisma.scene.update({ where: { id: sc.id }, data: { status: "assembled" } });
            await persistAssemblyCheckpoint(options.runId, ep.id, {
              completedSegmentSceneIds: sceneSegments.map((s) => s.sceneId),
            });
            await prisma.pipelineEvent.create({
              data: {
                projectId,
                ...(options.runId ? { runId: options.runId } : {}),
                stage: "assembly",
                level: "info",
                message: "Scene segment cache hit reused",
                payload: { sceneId: sc.id, cacheHit: true, assetId: reusable.id },
              },
            });
            continue;
          }
        }
      }

      try {
        const segmentStartedAt = Date.now();
        const prev = await latestSceneVideo(sc.id);
        const nextVersion = (prev?.version ?? 0) + 1;
        const latestMixed = await prisma.asset.findFirst({
          where: {
            ownerType: "scene",
            ownerId: sc.id,
            assetType: "scene_mixed_audio",
          },
          orderBy: [{ version: "desc" }, { createdAt: "desc" }],
        });
        const nextMixedVersion = (latestMixed?.version ?? 0) + 1;
        const reusedMixed = await loadReusableSceneMixedAudio({
          outputRoot,
          sceneId: sc.id,
          expectedCacheKey: plan.mixedAudioCacheKey,
        });
        let mixedAudioReuse:
          | {
              absolutePath: string;
              sourceAssetId: string;
              mixedAudio: {
                soundtrackCueId: string;
                soundtrackFallbackUsed: boolean;
                ambientCueId: string;
                ambientFallbackUsed: boolean;
                silenceIntent: boolean;
                checks: Record<string, unknown>;
              };
            }
          | undefined;
        if (reusedMixed) {
          const p = reusedMixed.payload;
          mixedAudioReuse = {
            absolutePath: reusedMixed.absolutePath,
            sourceAssetId: reusedMixed.asset.id,
            mixedAudio: {
              soundtrackCueId: p.soundtrackCueId,
              soundtrackFallbackUsed: p.soundtrackFallbackUsed,
              ambientCueId: p.ambientCueId,
              ambientFallbackUsed: p.ambientFallbackUsed,
              silenceIntent: p.silenceIntent,
              checks: p.checks,
            },
          };
          await prisma.pipelineEvent.create({
            data: {
              projectId,
              ...(options.runId ? { runId: options.runId } : {}),
              stage: "assembly",
              level: "info",
              message: "Scene mixed audio cache hit reused",
              payload: {
                sceneId: sc.id,
                cacheHit: true,
                assetId: reusedMixed.asset.id,
                mixedAudioCacheKey: plan.mixedAudioCacheKey,
              },
            },
          });
        }
        const out = await renderSceneSegment({
          outputRoot,
          projectId,
          plan,
          version: nextVersion,
          mixedAudioVersion: nextMixedVersion,
          mixedAudioReuse,
        });
        const validation = await validateRenderedVideo({
          absolutePath: out.absolutePath,
          expectedWidth: 1080,
          expectedHeight: 1920,
          requireSubtitleBurnIn: true,
        });
        if (!validation.ok) {
          failedSceneIds.push(sc.id);
          failedSceneReasons.set(
            sc.id,
            typedFailure(
              "segment_validation_failure",
              validation.failureReason ?? "segment_validation_failed",
            ),
          );
          await prisma.asset.create({
            data: {
              ownerType: "scene",
              ownerId: sc.id,
              assetType: "scene_video",
              uri: out.uri,
              metadata: {
                stageName: "assembly",
                sceneId: sc.id,
                segmentCacheKey: plan.cacheKey,
                motionPlanHash: plan.motionPlanHash,
                sceneMixedAudioAssetId: out.sceneMixedAudioAssetId,
                ffmpegCommand: out.ffmpeg.command,
                ffmpegStderr: out.ffmpeg.stderr,
                mixedAudio: out.mixedAudio,
                validationChecks: validation.checks,
                validationFailure: validation.failureReason ?? "segment_validation_failed",
                coreFailureCode: CoreMediaFailureCode.OUTPUT_VALIDATION,
                status: "failed",
              } as object,
              version: nextVersion,
              status: "failed",
              projectId,
            },
          });
          await prisma.pipelineEvent.create({
            data: {
              projectId,
              ...(options.runId ? { runId: options.runId } : {}),
              stage: "assembly",
              level: "error",
              message: "Scene segment validation failed",
              payload: {
                sceneId: sc.id,
                failureType: "segment_validation_failure",
                coreFailureCode: CoreMediaFailureCode.OUTPUT_VALIDATION,
                failureReason: validation.failureReason ?? "segment_validation_failed",
                durationMs: Date.now() - segmentStartedAt,
              },
            },
          });
          assetCount += 1;
          continue;
        }

        await prisma.asset.updateMany({
          where: {
            ownerType: "scene",
            ownerId: sc.id,
            assetType: "scene_video",
            status: "ready",
          },
          data: { status: "superseded" },
        });
        const created = await prisma.asset.create({
          data: {
            ownerType: "scene",
            ownerId: sc.id,
            assetType: "scene_video",
            uri: out.uri,
            metadata: {
              stageName: "assembly",
              sceneId: sc.id,
              segmentCacheKey: plan.cacheKey,
              motionPlanHash: plan.motionPlanHash,
              primaryVisualAssetId: plan.stillAsset.id,
              visualSource: plan.visualSource,
              audioAssetId: audio.id,
              subtitleAssetId: subtitle.id,
              sceneMixedAudioAssetId: out.sceneMixedAudioAssetId,
              ffmpegCommand: out.ffmpeg.command,
              ffmpegStderr: out.ffmpeg.stderr,
              mixedAudio: out.mixedAudio,
              soundtrackCueId: out.mixedAudio.soundtrackCueId,
              ambientCueId: out.mixedAudio.ambientCueId,
              validationChecks: validation.checks,
              status: "ready",
            } as object,
            version: nextVersion,
            status: "ready",
            projectId,
          },
        });
        assetCount += 1;
        sceneSegments.push({ sceneId: sc.id, absPath: out.absolutePath, assetId: created.id });
        await prisma.scene.update({ where: { id: sc.id }, data: { status: "assembled" } });
        await prisma.pipelineEvent.create({
          data: {
            projectId,
            ...(options.runId ? { runId: options.runId } : {}),
            stage: "assembly",
            level: "info",
            message: "Scene segment rendered",
            payload: {
              sceneId: sc.id,
              durationMs: Date.now() - segmentStartedAt,
              cacheHit: false,
              mixedAudioCacheHit: !!mixedAudioReuse,
              assetId: created.id,
              sceneMixedAudioAssetId: out.sceneMixedAudioAssetId,
            },
          },
        });
        await persistAssemblyCheckpoint(options.runId, ep.id, {
          completedSegmentSceneIds: sceneSegments.map((s) => s.sceneId),
        });
      } catch (e) {
        const coreFailureCode = coreFailureCodeFromUnknown(e);
        failedSceneIds.push(sc.id);
        failedSceneReasons.set(
          sc.id,
          typedFailure(
            "segment_render_failure",
            e instanceof Error ? e.message : "segment_render_failed",
          ),
        );
        await prisma.pipelineEvent.create({
          data: {
            projectId,
            ...(options.runId ? { runId: options.runId } : {}),
            stage: "assembly",
            level: "error",
            message: "Scene segment render failed",
            payload: {
              sceneId: sc.id,
              failureType: "segment_render_failure",
              coreFailureCode,
              error: e instanceof Error ? e.message : "segment_render_failed",
            },
          },
        });
      }
    }

    if (failedSceneIds.length > 0) {
      await persistAssemblyCheckpoint(options.runId, ep.id, {
        failedSegmentSceneIds: failedSceneIds,
      });
      const reasonDetails = failedSceneIds
        .slice(0, 5)
        .map((id) => `${id}:${failedSceneReasons.get(id) ?? "unknown"}`)
        .join(", ");
      failures.push({
        episodeId: ep.id,
        reason: `One or more scene segments failed to render (${reasonDetails})`,
        failedSceneIds,
        coreFailureCode: CoreMediaFailureCode.RENDER,
      });
      continue;
    }

    const sortedSceneSegments = sceneSegments.slice().sort((a, b) => {
      const sa = ep.scenes.find((s) => s.id === a.sceneId)?.sceneNumber ?? 0;
      const sb = ep.scenes.find((s) => s.id === b.sceneId)?.sceneNumber ?? 0;
      return sa - sb;
    });
    const sortedSegments = sortedSceneSegments.map((s) => s.absPath);
    for (const seg of sortedSceneSegments) {
      const v = await validateRenderedVideo({
        absolutePath: seg.absPath,
        expectedWidth: 1080,
        expectedHeight: 1920,
        requireSubtitleBurnIn: true,
      });
      if (!v.ok) {
        failures.push({
          episodeId: ep.id,
          reason: typedFailure(
            "segment_validation_failure",
            `${seg.sceneId}:${v.failureReason ?? "segment_preflight_validation_failed"}`,
          ),
          failedSceneIds: [seg.sceneId],
          coreFailureCode: CoreMediaFailureCode.OUTPUT_VALIDATION,
        });
        await persistAssemblyCheckpoint(options.runId, ep.id, {
          failedSegmentSceneIds: [seg.sceneId],
        });
        await prisma.pipelineEvent.create({
          data: {
            projectId,
            ...(options.runId ? { runId: options.runId } : {}),
            stage: "assembly",
            level: "error",
            message: "Scene segment preflight validation failed",
            payload: {
              sceneId: seg.sceneId,
              failureType: "segment_validation_failure",
              coreFailureCode: CoreMediaFailureCode.OUTPUT_VALIDATION,
              failureReason: v.failureReason ?? "segment_preflight_validation_failed",
            },
          },
        });
        continue;
      }
    }
    const hasEpisodeFailure = failures.some((f) => f.episodeId === ep.id);
    if (hasEpisodeFailure) continue;
    const transitionHints = sortedSceneSegments.map((s) => {
      const scene = ep.scenes.find((x) => x.id === s.sceneId);
      const mp = asObj(scene?.motionPlan ?? null);
      return typeof mp?.transitionHint === "string" ? mp.transitionHint : "cut";
    });
    try {
      await persistAssemblyCheckpoint(options.runId, ep.id, {
        phase: "concat",
        concatStarted: true,
      });
      const latestFinal = await prisma.asset.findFirst({
        where: { ownerType: "episode", ownerId: ep.id, assetType: "final_mp4" },
        orderBy: [{ version: "desc" }, { createdAt: "desc" }],
      });
      const nextVersion = (latestFinal?.version ?? 0) + 1;
      const finalCacheKey = stableHash({
        stageName: "assembly_episode_concat",
        episodeId: ep.id,
        sceneSegmentAssetIds: sceneSegments.map((x) => x.assetId),
        ffmpegConfigVersion: "ffmpeg-assembly-v1",
      });
      const concatOut = await concatEpisode({
        outputRoot,
        projectId,
        episodeId: ep.id,
        version: nextVersion,
        segmentAbsPaths: sortedSegments,
        transitionHints,
      });
      const validation = await validateRenderedVideo({
        absolutePath: concatOut.absolutePath,
        expectedWidth: 1080,
        expectedHeight: 1920,
        requireSubtitleBurnIn: true,
        minDurationSec: 2,
      });
      if (!validation.ok) {
        failures.push({
          episodeId: ep.id,
          reason: typedFailure(
            "final_output_validation_failure",
            validation.failureReason ?? "final_validation_failed",
          ),
          coreFailureCode: CoreMediaFailureCode.OUTPUT_VALIDATION,
        });
        await prisma.asset.create({
          data: {
            ownerType: "episode",
            ownerId: ep.id,
            assetType: "final_mp4",
            uri: concatOut.uri,
            metadata: {
              stageName: "assembly",
              finalCacheKey,
              ffmpegCommand: concatOut.ffmpeg.command,
              ffmpegStderr: concatOut.ffmpeg.stderr,
              validationChecks: validation.checks,
              validationFailure: validation.failureReason,
              coreFailureCode: CoreMediaFailureCode.OUTPUT_VALIDATION,
              status: "failed",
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
            stage: "assembly",
            level: "error",
            message: "Final output validation failed",
            payload: {
              episodeId: ep.id,
              failureType: "final_output_validation_failure",
              coreFailureCode: CoreMediaFailureCode.OUTPUT_VALIDATION,
              failureReason: validation.failureReason ?? "final_validation_failed",
            },
          },
        });
        await persistAssemblyCheckpoint(options.runId, ep.id, {
          finalOutputAttempted: true,
          finalOutputReady: false,
        });
        continue;
      }

      await prisma.asset.updateMany({
        where: { ownerType: "episode", ownerId: ep.id, assetType: "final_mp4", status: "ready" },
        data: { status: "superseded" },
      });
      await prisma.asset.create({
        data: {
          ownerType: "episode",
          ownerId: ep.id,
          assetType: "final_mp4",
          uri: concatOut.uri,
          metadata: {
            episodeId: ep.id,
            stageName: "assembly",
            generationSource: "ffmpeg",
            generationModel: "ffmpeg-assembly-v1",
            finalCacheKey,
            sceneSegmentAssetIds: sceneSegments.map((x) => x.assetId),
            ffmpegCommand: concatOut.ffmpeg.command,
            ffmpegStderr: concatOut.ffmpeg.stderr,
            validationChecks: validation.checks,
            subtitleMode: "burn_in",
            version: nextVersion,
          } as object,
          version: nextVersion,
          status: "ready",
          projectId,
        },
      });
      assetCount += 1;
      await prisma.episode.update({ where: { id: ep.id }, data: { status: "completed" } });
      await persistAssemblyCheckpoint(options.runId, ep.id, {
        finalOutputAttempted: true,
        finalOutputReady: true,
      });
    } catch (e) {
      await prisma.pipelineEvent.create({
        data: {
          projectId,
          ...(options.runId ? { runId: options.runId } : {}),
          stage: "assembly",
          level: "error",
          message: "Episode concat failed",
          payload: {
            episodeId: ep.id,
            failureType: "concat_graph_failure",
            coreFailureCode: CoreMediaFailureCode.CONCAT_FINAL_OUTPUT,
            failureReason: e instanceof Error ? e.message : "episode_concat_failed",
          },
        },
      });
      failures.push({
        episodeId: ep.id,
        reason: typedFailure(
          "concat_graph_failure",
          e instanceof Error ? e.message : "episode_concat_failed",
        ),
        coreFailureCode: CoreMediaFailureCode.CONCAT_FINAL_OUTPUT,
      });
    }
  }

  return {
    episodeCount: project.episodes.length,
    assetCount,
    source: "ffmpeg",
    failures,
  };
}
