import { relative, resolve } from "node:path";
import type { Asset } from "@prisma/client";
import { prisma } from "../lib/prisma.js";
import type { MixedSceneAudio } from "./audio-layer-mix.js";
import type { MixedAudioValidationResult } from "./validate-mixed-audio.js";
import { validateMixedAudio } from "./validate-mixed-audio.js";
import type { SceneRenderPlan } from "./build-scene-render-plan.js";

function asObj(v: unknown): Record<string, unknown> | null {
  return v && typeof v === "object" && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : null;
}

function assetRelPath(uri: string): string | null {
  if (!uri.startsWith("asset:///")) return null;
  return uri.slice("asset:///".length);
}

export type MixedAudioPersistPayload = {
  soundtrackCueId: string;
  soundtrackFallbackUsed: boolean;
  ambientCueId: string;
  ambientFallbackUsed: boolean;
  silenceIntent: boolean;
  checks: Record<string, unknown>;
};

export function mixedAudioPayloadFromAssetMetadata(m: Record<string, unknown>): MixedAudioPersistPayload {
  return {
    soundtrackCueId: typeof m.soundtrackCueId === "string" ? m.soundtrackCueId : "",
    soundtrackFallbackUsed: m.soundtrackFallbackUsed === true,
    ambientCueId: typeof m.ambientCueId === "string" ? m.ambientCueId : "",
    ambientFallbackUsed: m.ambientFallbackUsed === true,
    silenceIntent: m.silenceIntent === true,
    checks: asObj(m.validationChecks) ?? {},
  };
}

/**
 * Resolve a ready scene_mixed_audio asset matching the cache key and passing validateMixedAudio.
 * Prefers SceneActiveAsset pointer when it matches the key.
 */
export async function loadReusableSceneMixedAudio(input: {
  outputRoot: string;
  sceneId: string;
  expectedCacheKey: string;
}): Promise<{ asset: Asset; absolutePath: string; payload: MixedAudioPersistPayload } | null> {
  const validateCandidate = async (
    asset: Asset | null,
  ): Promise<{ asset: Asset; absolutePath: string; payload: MixedAudioPersistPayload } | null> => {
    if (!asset || asset.status !== "ready" || asset.assetType !== "scene_mixed_audio") return null;
    const m = asObj(asset.metadata);
    if (!m || m.mixedAudioCacheKey !== input.expectedCacheKey) return null;
    const rel = assetRelPath(asset.uri);
    if (!rel) return null;
    const abs = resolve(input.outputRoot, rel).replace(/\\/g, "/");
    const expectedDurationSec =
      typeof m.expectedDurationSec === "number" && m.expectedDurationSec > 0
        ? m.expectedDurationSec
        : 8;
    const soundtrackRequired = m.soundtrackRequired === true;
    const ambientRequired = m.ambientRequired === true;
    const silenceIntent = m.silenceIntent === true;
    const v = await validateMixedAudio({
      absolutePath: abs,
      expectedDurationSec,
      soundtrackRequired,
      ambientRequired,
      silenceIntent,
    });
    if (!v.ok) return null;
    return { asset, absolutePath: abs, payload: mixedAudioPayloadFromAssetMetadata(m) };
  };

  const ptr = await prisma.sceneActiveAsset.findUnique({
    where: { sceneId_assetType: { sceneId: input.sceneId, assetType: "scene_mixed_audio" } },
  });
  if (ptr) {
    const a = await prisma.asset.findUnique({ where: { id: ptr.assetId } });
    const hit = await validateCandidate(a);
    if (hit) return hit;
  }

  const rows = await prisma.asset.findMany({
    where: {
      ownerType: "scene",
      ownerId: input.sceneId,
      assetType: "scene_mixed_audio",
      status: "ready",
    },
    orderBy: [{ version: "desc" }, { createdAt: "desc" }],
  });
  for (const r of rows) {
    const hit = await validateCandidate(r);
    if (hit) return hit;
  }
  return null;
}

export async function persistSceneMixedAudioAsset(input: {
  projectId: string;
  sceneId: string;
  plan: SceneRenderPlan;
  version: number;
  outputRoot: string;
  absolutePath: string;
  durationSec: number;
  mixed: MixedSceneAudio;
  mixedValidation: MixedAudioValidationResult;
}): Promise<{ id: string; uri: string }> {
  const rel = relative(resolve(input.outputRoot), resolve(input.absolutePath)).replace(/\\/g, "/");
  const uri = `asset:///${rel}`;

  await prisma.asset.updateMany({
    where: {
      ownerType: "scene",
      ownerId: input.sceneId,
      assetType: "scene_mixed_audio",
      status: "ready",
    },
    data: { status: "superseded" },
  });

  const soundtrackRequired = !!input.plan.soundtrackCueId;
  const ambientRequired = !!input.plan.ambientCueId && !input.mixed.ambient.silenceIntent;

  const created = await prisma.asset.create({
    data: {
      ownerType: "scene",
      ownerId: input.sceneId,
      assetType: "scene_mixed_audio",
      uri,
      version: input.version,
      status: "ready",
      projectId: input.projectId,
      metadata: {
        stageName: "assembly_scene_mixed_audio",
        sceneId: input.sceneId,
        mixedAudioCacheKey: input.plan.mixedAudioCacheKey,
        audioAssetId: input.plan.audioAsset.id,
        expectedDurationSec: input.durationSec,
        soundtrackRequired,
        ambientRequired,
        silenceIntent: input.mixed.ambient.silenceIntent,
        soundtrackCueId: input.mixed.soundtrack.selectedCueId,
        soundtrackFallbackUsed: input.mixed.soundtrack.fallbackUsed,
        ambientCueId: input.mixed.ambient.selectedCueId,
        ambientFallbackUsed: input.mixed.ambient.fallbackUsed,
        validationChecks: input.mixedValidation.checks,
        ffmpegCommand: input.mixed.ffmpeg.command,
        ffmpegStderr: input.mixed.ffmpeg.stderr,
        audioMixConfigVersion: "audio-layer-mix-v1",
      } as object,
    },
  });

  await prisma.sceneActiveAsset.upsert({
    where: { sceneId_assetType: { sceneId: input.sceneId, assetType: "scene_mixed_audio" } },
    create: { sceneId: input.sceneId, assetType: "scene_mixed_audio", assetId: created.id },
    update: { assetId: created.id },
  });

  return { id: created.id, uri };
}
