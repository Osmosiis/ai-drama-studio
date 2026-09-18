import { resolve } from "node:path";
import type { Asset, Scene } from "@prisma/client";
import { stableHash } from "../lib/cache-key.js";

export type SceneRenderPlan = {
  sceneId: string;
  sceneNumber: number;
  episodeId: string;
  /** Primary visual input (scene_still or scene_performance_video). */
  stillAsset: Asset;
  audioAsset: Asset;
  subtitleAsset: Asset;
  stillAbsPath: string;
  audioAbsPath: string;
  subtitleAbsPath: string;
  durationSecHint: number;
  /** Full segment cache key (visual + motion + subs + layered audio inputs). */
  cacheKey: string;
  /** Inputs that define the layered scene mix only (voice + cues + layer plan). */
  mixedAudioCacheKey: string;
  motionPlanHash: string;
  transitionHint: string;
  cameraMove: string;
  audioLayerPlan: Record<string, unknown> | null;
  soundtrackCueId: string | null;
  ambientCueId: string | null;
  /** `still` — looped raster + zoompan; `performance_video` — mux video without still loop. */
  visualSource: "still" | "performance_video";
};

function assetRelPath(uri: string): string | null {
  if (!uri.startsWith("asset:///")) return null;
  return uri.slice("asset:///".length);
}

function asObj(v: unknown): Record<string, unknown> | null {
  return v && typeof v === "object" && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : null;
}

function buildSceneVisualPlan(input: {
  outputRoot: string;
  scene: Scene;
  visualAsset: Asset;
  visualSource: "still" | "performance_video";
  audioAsset: Asset;
  subtitleAsset: Asset;
}): SceneRenderPlan {
  const visualRel = assetRelPath(input.visualAsset.uri);
  const audioRel = assetRelPath(input.audioAsset.uri);
  const subtitleRel = assetRelPath(input.subtitleAsset.uri);
  if (!visualRel || !audioRel || !subtitleRel) {
    throw new Error(`Scene ${input.scene.id} has non-local active assets`);
  }
  const mp = asObj(input.scene.motionPlan);
  const ap = asObj(input.scene.audioPlan);
  const durationSecHint =
    typeof ap?.estimatedDurationSec === "number" && ap.estimatedDurationSec > 0
      ? ap.estimatedDurationSec
      : 8;
  const motionPlanHash = stableHash(input.scene.motionPlan ?? null);
  const transitionHint =
    typeof mp?.transitionHint === "string" ? mp.transitionHint : "cut";
  const cameraMove = typeof mp?.cameraMove === "string" ? mp.cameraMove : "hold";
  const audioLayerPlan =
    ap && typeof ap.audioLayerPlan === "object" && ap.audioLayerPlan !== null
      ? (ap.audioLayerPlan as Record<string, unknown>)
      : null;
  const soundtrackCue = asObj(ap?.soundtrackCue);
  const ambientCue = asObj(ap?.ambientCue);
  const soundtrackCueId =
    soundtrackCue && typeof soundtrackCue.id === "string"
      ? soundtrackCue.id
      : null;
  const ambientCueId =
    ambientCue && typeof ambientCue.id === "string" ? ambientCue.id : null;

  const mixedAudioCacheKey = stableHash({
    stageName: "scene_mixed_audio",
    sceneId: input.scene.id,
    audioAssetId: input.audioAsset.id,
    soundtrackCueId,
    ambientCueId,
    audioLayerPlan,
    audioMixConfigVersion: "audio-layer-mix-v1",
  });

  const ffmpegConfigVersion =
    input.visualSource === "performance_video"
      ? "ffmpeg-assembly-performance-v1"
      : "ffmpeg-assembly-v1";

  const cacheKey = stableHash({
    stageName: "assembly_scene_render",
    sceneId: input.scene.id,
    primaryVisualAssetId: input.visualAsset.id,
    visualSource: input.visualSource,
    audioAssetId: input.audioAsset.id,
    subtitleAssetId: input.subtitleAsset.id,
    motionPlanHash,
    soundtrackCueId,
    ambientCueId,
    audioLayerPlan,
    mixedAudioCacheKey,
    ffmpegConfigVersion,
  });

  return {
    sceneId: input.scene.id,
    sceneNumber: input.scene.sceneNumber,
    episodeId: input.scene.episodeId,
    stillAsset: input.visualAsset,
    audioAsset: input.audioAsset,
    subtitleAsset: input.subtitleAsset,
    stillAbsPath: resolve(input.outputRoot, visualRel),
    audioAbsPath: resolve(input.outputRoot, audioRel),
    subtitleAbsPath: resolve(input.outputRoot, subtitleRel),
    durationSecHint,
    cacheKey,
    mixedAudioCacheKey,
    motionPlanHash,
    transitionHint,
    cameraMove,
    audioLayerPlan,
    soundtrackCueId,
    ambientCueId,
    visualSource: input.visualSource,
  };
}

export function buildSceneRenderPlan(input: {
  outputRoot: string;
  scene: Scene;
  stillAsset: Asset;
  audioAsset: Asset;
  subtitleAsset: Asset;
}): SceneRenderPlan {
  return buildSceneVisualPlan({
    outputRoot: input.outputRoot,
    scene: input.scene,
    visualAsset: input.stillAsset,
    visualSource: "still",
    audioAsset: input.audioAsset,
    subtitleAsset: input.subtitleAsset,
  });
}

export function buildSceneRenderPlanForPerformance(input: {
  outputRoot: string;
  scene: Scene;
  performanceVideoAsset: Asset;
  audioAsset: Asset;
  subtitleAsset: Asset;
}): SceneRenderPlan {
  return buildSceneVisualPlan({
    outputRoot: input.outputRoot,
    scene: input.scene,
    visualAsset: input.performanceVideoAsset,
    visualSource: "performance_video",
    audioAsset: input.audioAsset,
    subtitleAsset: input.subtitleAsset,
  });
}
