import { mkdir } from "node:fs/promises";
import { dirname, relative, resolve } from "node:path";
import { CoreMediaError, CoreMediaFailureCode } from "../core-media/core-media-errors.js";
import { runFfmpeg } from "./ffmpeg-runner.js";
import { ffmpegSubtitleFilter } from "./subtitle-burnin.js";
import { durationSecFromAudioMedia } from "./audio-mux.js";
import type { SceneRenderPlan } from "./build-scene-render-plan.js";
import { mixSceneAudioLayers } from "./audio-layer-mix.js";
import { validateMixedAudio } from "./validate-mixed-audio.js";
import { persistSceneMixedAudioAsset } from "./scene-mixed-audio.js";

export type SceneRenderOutput = {
  uri: string;
  absolutePath: string;
  durationSec: number;
  /** Active persisted scene_mixed_audio row when mix ran or was reused from DB. */
  sceneMixedAudioAssetId: string | null;
  ffmpeg: { command: string[]; stderr: string };
  mixedAudio: {
    soundtrackCueId: string;
    soundtrackFallbackUsed: boolean;
    ambientCueId: string;
    ambientFallbackUsed: boolean;
    silenceIntent: boolean;
    checks: Record<string, unknown>;
  };
};

function motionFilter(cameraMove: string, fps: number, durationSec: number): string {
  if (cameraMove === "slow_push_in") {
    return `zoompan=z='min(1.18,1+on*0.00035)':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=${durationSec * fps}:s=1080x1920:fps=${fps}`;
  }
  if (cameraMove === "slow_pull_out") {
    return `zoompan=z='max(1.0,1.18-on*0.00035)':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=${durationSec * fps}:s=1080x1920:fps=${fps}`;
  }
  if (cameraMove === "pan_left") {
    return `zoompan=z='1.05':x='max(0,iw/2-(iw/zoom/2)-on*0.2)':y='ih/2-(ih/zoom/2)':d=${durationSec * fps}:s=1080x1920:fps=${fps}`;
  }
  if (cameraMove === "pan_right") {
    return `zoompan=z='1.05':x='min(iw-iw/zoom,iw/2-(iw/zoom/2)+on*0.2)':y='ih/2-(ih/zoom/2)':d=${durationSec * fps}:s=1080x1920:fps=${fps}`;
  }
  if (cameraMove === "subtle_shake") {
    return `zoompan=z='1.03':x='iw/2-(iw/zoom/2)+sin(on/8)*2':y='ih/2-(ih/zoom/2)+cos(on/11)*2':d=${durationSec * fps}:s=1080x1920:fps=${fps}`;
  }
  return `zoompan=z='1.0':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=${durationSec * fps}:s=1080x1920:fps=${fps}`;
}

function transitionTailFilter(transitionHint: string, durationSec: number): string {
  if (transitionHint === "fade") return ",fade=t=out:st=max(0\\,T-0.35):d=0.35";
  if (transitionHint === "dip_to_black") return ",fade=t=out:st=max(0\\,T-0.55):d=0.55";
  if (transitionHint === "hold_then_cut") return `,tpad=stop_mode=clone:stop_duration=${Math.min(0.35, durationSec * 0.1)}`;
  return "";
}

export async function renderSceneSegment(input: {
  outputRoot: string;
  projectId: string;
  plan: SceneRenderPlan;
  version: number;
  /** Next version for a newly written mixed wav; ignored when mixedAudioReuse is set. */
  mixedAudioVersion: number;
  mixedAudioReuse?: {
    absolutePath: string;
    sourceAssetId: string;
    mixedAudio: SceneRenderOutput["mixedAudio"];
  };
}): Promise<SceneRenderOutput> {
  const dir = resolve(input.outputRoot, input.projectId, "scene-video-segments");
  await mkdir(dir, { recursive: true });
  const abs = resolve(dir, `${input.plan.sceneId}-v${input.version}.mp4`);
  await mkdir(dirname(abs), { recursive: true });
  const rel = relative(resolve(input.outputRoot), abs).replace(/\\/g, "/");
  const uri = `asset:///${rel}`;

  const audioDuration = await durationSecFromAudioMedia(input.plan.audioAbsPath);
  const durationSec = Math.max(1, Math.round(Math.max(audioDuration, input.plan.durationSecHint)));

  let mixedAbsPath: string;
  let sceneMixedAudioAssetId: string | null = null;
  let mixedAudio: SceneRenderOutput["mixedAudio"];

  if (input.mixedAudioReuse) {
    mixedAbsPath = input.mixedAudioReuse.absolutePath;
    sceneMixedAudioAssetId = input.mixedAudioReuse.sourceAssetId;
    mixedAudio = input.mixedAudioReuse.mixedAudio;
  } else {
    const mixed = await mixSceneAudioLayers({
      outputRoot: input.outputRoot,
      projectId: input.projectId,
      sceneId: input.plan.sceneId,
      outputVersion: input.mixedAudioVersion,
      voiceAbsPath: input.plan.audioAbsPath,
      durationSecHint: durationSec,
      soundtrackCueId: input.plan.soundtrackCueId,
      ambientCueId: input.plan.ambientCueId,
      audioLayerPlan: input.plan.audioLayerPlan,
    });
    const mixedValidation = await validateMixedAudio({
      absolutePath: mixed.absolutePath,
      expectedDurationSec: durationSec,
      soundtrackRequired: !!input.plan.soundtrackCueId,
      ambientRequired: !!input.plan.ambientCueId && !mixed.ambient.silenceIntent,
      silenceIntent: mixed.ambient.silenceIntent,
    });
    if (!mixedValidation.ok) {
      throw new CoreMediaError(
        mixedValidation.failureReason ?? "mixed_audio_validation_failed",
        CoreMediaFailureCode.MIX,
      );
    }
    const persisted = await persistSceneMixedAudioAsset({
      projectId: input.projectId,
      sceneId: input.plan.sceneId,
      plan: input.plan,
      version: input.mixedAudioVersion,
      outputRoot: input.outputRoot,
      absolutePath: mixed.absolutePath,
      durationSec,
      mixed,
      mixedValidation,
    });
    sceneMixedAudioAssetId = persisted.id;
    mixedAbsPath = mixed.absolutePath;
    mixedAudio = {
      soundtrackCueId: mixed.soundtrack.selectedCueId,
      soundtrackFallbackUsed: mixed.soundtrack.fallbackUsed,
      ambientCueId: mixed.ambient.selectedCueId,
      ambientFallbackUsed: mixed.ambient.fallbackUsed,
      silenceIntent: mixed.ambient.silenceIntent,
      checks: mixedValidation.checks,
    };
  }

  const fps = 30;
  const subtitleFilter = ffmpegSubtitleFilter(input.plan.subtitleAbsPath);
  const tail = transitionTailFilter(input.plan.transitionHint, durationSec);
  const baseScale = "scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920";
  const perf = input.plan.visualSource === "performance_video";
  const videoFilter = perf
    ? `${baseScale},tpad=stop_mode=clone:stop_duration=${durationSec},${subtitleFilter}${tail}`
    : `${baseScale},${motionFilter(input.plan.cameraMove, fps, durationSec)},${subtitleFilter}${tail}`;

  const args = perf
    ? [
        "-i",
        input.plan.stillAbsPath,
        "-i",
        mixedAbsPath,
        "-vf",
        videoFilter,
        "-map",
        "0:v:0",
        "-map",
        "1:a:0",
        "-c:v",
        "libx264",
        "-pix_fmt",
        "yuv420p",
        "-r",
        `${fps}`,
        "-c:a",
        "aac",
        "-af",
        "aresample=async=1:first_pts=0",
        "-shortest",
        abs,
      ]
    : [
        "-loop",
        "1",
        "-i",
        input.plan.stillAbsPath,
        "-i",
        mixedAbsPath,
        "-vf",
        videoFilter,
        "-c:v",
        "libx264",
        "-pix_fmt",
        "yuv420p",
        "-r",
        `${fps}`,
        "-c:a",
        "aac",
        "-af",
        "aresample=async=1:first_pts=0",
        "-shortest",
        abs,
      ];

  const result = await runFfmpeg(args);
  if (!result.ok) {
    throw new CoreMediaError(
      result.failureReason ?? "scene_segment_render_failed",
      CoreMediaFailureCode.RENDER,
    );
  }
  return {
    uri,
    absolutePath: abs,
    durationSec,
    sceneMixedAudioAssetId,
    ffmpeg: { command: result.command, stderr: result.stderr },
    mixedAudio,
  };
}
