import { assetRootAbsolutePath } from "../config/env.js";
import { resolveCharacterReferencePortraits } from "../media-generation/character-reference-resolve.js";
import { prisma } from "../lib/prisma.js";
import { validateAudioPerformanceMetadata } from "./validate-audio-performance.js";
import { validateEpisode } from "./validate-episode.js";
import { validateHookPerformance } from "./validate-hook-performance.js";
import { validateScene } from "./validate-scene.js";
import { validateSyncQuality } from "./validate-sync-quality.js";
import { validateActiveSceneMixedAudioAsset } from "./validate-scene-mixed-audio.js";
import { validateVisualDriftForScene } from "./visual-drift-validation.js";
import { validatePerformanceContinuityForScene } from "./validate-performance-continuity.js";
import { validateSpeakingSyncForScene } from "./validate-speaking-sync.js";
import { validatePerformanceClip } from "../performance-video/validate-performance-clip.js";

export type RunValidationResult = {
  sceneCount: number;
  episodeCount: number;
  failCount: number;
  passCount: number;
};

type SceneType =
  | "scene_still"
  | "scene_performance_video"
  | "audio_mix"
  | "subtitle_track"
  | "scene_mixed_audio";

export async function runValidationForProject(
  projectId: string,
): Promise<RunValidationResult> {
  const project = await prisma.project.findUnique({
    where: { id: projectId },
    include: {
      characters: true,
      locations: true,
      episodes: {
        orderBy: { partNumber: "asc" },
        include: { scenes: { orderBy: { sceneNumber: "asc" } } },
      },
    },
  });
  if (!project) throw new Error("Project not found");

  const characterRefResolve = await resolveCharacterReferencePortraits(projectId, project.characters);
  const outputRoot = assetRootAbsolutePath();

  const sceneIds = project.episodes.flatMap((e) => e.scenes.map((s) => s.id));
  const sceneAssets = await prisma.sceneActiveAsset.findMany({
    where: { sceneId: { in: sceneIds } },
  });
  const activeAssetIds = [...new Set(sceneAssets.map((a) => a.assetId))];
  const activeAssets = activeAssetIds.length
    ? await prisma.asset.findMany({ where: { id: { in: activeAssetIds } } })
    : [];
  const activeById = new Map(activeAssets.map((a) => [a.id, a]));
  const activeBySceneType = new Map<string, (typeof activeAssets)[number]>();
  for (const p of sceneAssets) {
    const a = activeById.get(p.assetId);
    if (a) activeBySceneType.set(`${p.sceneId}:${p.assetType}`, a);
  }

  const latestBySceneType = new Map<string, (typeof activeAssets)[number]>();
  for (const sid of sceneIds) {
    for (const t of [
      "scene_still",
      "scene_performance_video",
      "audio_mix",
      "subtitle_track",
      "scene_mixed_audio",
    ] as SceneType[]) {
      const latest = await prisma.asset.findFirst({
        where: { ownerType: "scene", ownerId: sid, assetType: t },
        orderBy: [{ version: "desc" }, { createdAt: "desc" }],
      });
      if (latest) latestBySceneType.set(`${sid}:${t}`, latest);
    }
  }

  let passCount = 0;
  let failCount = 0;
  let sceneCount = 0;
  let episodeCount = 0;

  for (const ep of project.episodes) {
    for (const sc of ep.scenes) {
      sceneCount += 1;
      const pipelineMode = project.outputPipeline;
      const result = validateScene(
        sc,
        {
          scene_still: activeBySceneType.get(`${sc.id}:scene_still`) ?? null,
          scene_performance_video:
            activeBySceneType.get(`${sc.id}:scene_performance_video`) ?? null,
          audio_mix: activeBySceneType.get(`${sc.id}:audio_mix`) ?? null,
          subtitle_track: activeBySceneType.get(`${sc.id}:subtitle_track`) ?? null,
        },
        {
          scene_still: latestBySceneType.get(`${sc.id}:scene_still`) ?? null,
          scene_performance_video:
            latestBySceneType.get(`${sc.id}:scene_performance_video`) ?? null,
          audio_mix: latestBySceneType.get(`${sc.id}:audio_mix`) ?? null,
          subtitle_track: latestBySceneType.get(`${sc.id}:subtitle_track`) ?? null,
        },
        { outputPipeline: pipelineMode },
      );

      const mergedChecks = [...result.checks] as {
        name: string;
        pass: boolean;
        detail?: string;
      }[];

      if (sc.sceneNumber === 1) {
        const hv = validateHookPerformance(ep, sc);
        mergedChecks.push({
          name: "hook_performance",
          pass: hv.ok,
          detail: hv.failureReason ?? "ok",
        });
      }

      const ap = validateAudioPerformanceMetadata(
        activeBySceneType.get(`${sc.id}:audio_mix`) ?? null,
        sc.audioPlan,
      );
      for (const c of ap.checks) {
        mergedChecks.push({ name: c.name, pass: c.pass, detail: c.detail });
      }

      const sq = validateSyncQuality(
        sc,
        activeBySceneType.get(`${sc.id}:audio_mix`) ?? null,
        activeBySceneType.get(`${sc.id}:subtitle_track`) ?? null,
      );
      for (const c of sq.checks) {
        mergedChecks.push({ name: c.name, pass: c.pass, detail: c.detail });
      }

      const sceneIndex = ep.scenes.findIndex((s) => s.id === sc.id);
      const prevScene = sceneIndex > 0 ? ep.scenes[sceneIndex - 1] : null;
      if (pipelineMode === "illustrated_cinematic") {
        const drift = await validateVisualDriftForScene({
          outputRoot,
          scene: sc,
          characters: project.characters,
          locations: project.locations,
          portraitRefs: characterRefResolve.portraits,
          activeStill: activeBySceneType.get(`${sc.id}:scene_still`) ?? null,
          previousSceneActiveStill: prevScene
            ? activeBySceneType.get(`${prevScene.id}:scene_still`) ?? null
            : null,
        });
        for (const c of drift.checks) {
          mergedChecks.push({ name: c.name, pass: c.pass, detail: c.detail });
        }
        if (Object.keys(drift.characterDriftFlags).length > 0) {
          mergedChecks.push({
            name: "visual_drift_character_level_flags",
            pass: true,
            detail: JSON.stringify(drift.characterDriftFlags),
          });
        }
      } else {
        const perfCont = validatePerformanceContinuityForScene({
          scene: sc,
          previousScene: prevScene,
        });
        for (const c of perfCont.checks) {
          mergedChecks.push({ name: c.name, pass: c.pass, detail: c.detail });
        }
        const speak = await validateSpeakingSyncForScene({
          scene: sc,
          audioAsset: activeBySceneType.get(`${sc.id}:audio_mix`) ?? null,
          performanceAsset: activeBySceneType.get(`${sc.id}:scene_performance_video`) ?? null,
        });
        for (const c of speak.checks) {
          mergedChecks.push({ name: c.name, pass: c.pass, detail: c.detail });
        }
        const perfA = activeBySceneType.get(`${sc.id}:scene_performance_video`);
        if (perfA?.uri.startsWith("asset:///")) {
          const perfAbs = `${outputRoot}/${perfA.uri.slice("asset:///".length)}`.replace(/\\/g, "/");
          const pv = await validatePerformanceClip({ absolutePath: perfAbs });
          mergedChecks.push({
            name: "performance_clip_valid",
            pass: pv.ok,
            detail: pv.failureReason ?? "ok",
          });
        }
      }

      const sm = await validateActiveSceneMixedAudioAsset(
        activeBySceneType.get(`${sc.id}:scene_mixed_audio`) ?? null,
      );
      mergedChecks.push({ name: sm.name, pass: sm.pass, detail: sm.detail });

      const coreChecks = mergedChecks.slice(0, result.checks.length);
      const phaseChecks = mergedChecks.slice(result.checks.length);
      const coreOk = coreChecks.every((c) => c.pass);
      const phaseOk = phaseChecks.every((c) => c.pass);
      const passN = mergedChecks.filter((c) => c.pass).length;
      const score = mergedChecks.length ? passN / mergedChecks.length : result.score;
      const passFail = coreOk && phaseOk ? "pass" : "fail";
      let failureType = result.failureType;
      let failureReason = result.failureReason;
      if (!coreOk) {
        failureType = result.failureType;
        failureReason = result.failureReason;
      } else if (!phaseOk) {
        failureType = "asset_validation_failure";
        failureReason = phaseChecks.find((c) => !c.pass)?.detail ?? "phase12_validation_failed";
      }

      await prisma.validationResult.create({
        data: {
          ownerType: result.ownerType,
          ownerId: result.ownerId,
          checks: mergedChecks as unknown as object,
          score,
          passFail,
          failureType,
          failureReason,
          suggestedRepair: result.suggestedRepair,
          repairStage: null,
          repairTriggered: false,
          projectId,
        },
      });
      if (passFail === "pass") passCount += 1;
      else failCount += 1;
    }

    episodeCount += 1;
    const finalOutput = await prisma.asset.findFirst({
      where: { ownerType: "episode", ownerId: ep.id, assetType: "final_mp4" },
      orderBy: [{ version: "desc" }, { createdAt: "desc" }],
    });
    const er = validateEpisode(ep, finalOutput);
    await prisma.validationResult.create({
      data: {
        ownerType: er.ownerType,
        ownerId: er.ownerId,
        checks: er.checks as unknown as object,
        score: er.score,
        passFail: er.passFail,
        failureType: er.failureType,
        failureReason: er.failureReason,
        suggestedRepair: er.suggestedRepair,
        repairStage: null,
        repairTriggered: false,
        projectId,
      },
    });
    if (er.passFail === "pass") passCount += 1;
    else failCount += 1;
  }

  return { sceneCount, episodeCount, failCount, passCount };
}
