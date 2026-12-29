import { access } from "node:fs/promises";
import { resolve } from "node:path";
import type { Character, Location, Scene } from "@prisma/client";
import { rejectPaidResult, runPaidAttempt } from "../budget/paid-attempts.js";
import { runFfmpeg } from "../assembly/ffmpeg-runner.js";
import { stableHash } from "../lib/cache-key.js";
import { prisma } from "../lib/prisma.js";
import { resolveCharacterReferencePortraits } from "../media-generation/character-reference-resolve.js";
import { validateGeneratedMedia } from "../media-generation/validate-media-generation.js";
import { DEFAULT_CONDITIONED_IMAGE_MODEL } from "../media-generation/scene-image-openai-route.js";
import { resolveImageGenerationProvider } from "../providers/image-generation-registry.js";
import { serverEnv } from "../config/env.js";
import type { VideoReferenceAsset } from "../providers/video-generation.js";
import { PerformanceVideoError, PerformanceVideoFailureCode } from "./performance-video-errors.js";

const START_IMAGE_VERSION = "scene-start-v1";

function configurationError(message: string) {
  return new PerformanceVideoError(message, PerformanceVideoFailureCode.PROVIDER_CONFIGURATION);
}

export function selectedImageProvider(providerSelections: unknown): string | undefined {
  const value = (providerSelections as { image?: unknown } | null | undefined)?.image;
  return typeof value === "string" ? value : undefined;
}

/** Only OpenAI Images accepts character reference images here. Never chosen on the user's behalf. */
export function assertStartingImageProvider(providerSelections: unknown): void {
  const selected = selectedImageProvider(providerSelections);
  if (selected === "openai") return;
  throw configurationError(
    `Paid performance video needs a scene image provider that accepts character references. Selected: ${selected ?? "none"}. ` +
      "Only OpenAI Images supports this; select it explicitly under Scene images (this uses your OpenAI key).",
  );
}

/** Characters named in the scene, or the whole cast when none is named. */
export function charactersInScene(scene: Scene, characters: Character[]): Character[] {
  const text = JSON.stringify([scene.sceneSummary, scene.prompt, scene.audioPlan]).toLowerCase();
  const named = characters.filter((c) =>
    new RegExp(`(?<![\\p{L}\\p{N}])${c.name.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}\\p{N}])`, "u").test(text),
  );
  return named.length ? named : characters;
}

export type SceneStartingImage = {
  frame: VideoReferenceAsset;
  provenance: {
    assetId: string;
    version: number;
    provider: string;
    model: string;
    cacheKey: string;
    characterReferenceAssetIds: string[];
  };
};

/** Portraits for every character in the scene, or a clear error before anything is bought. */
export async function sceneReferences(projectId: string, scene: Scene, characters: Character[]) {
  const cast = charactersInScene(scene, characters);
  const resolved = await resolveCharacterReferencePortraits(projectId, cast);
  const portraits = cast.map((c) => resolved.portraits.find((p) => p.characterId === c.id));
  const missing = cast.filter((_, i) => !portraits[i]).map((c) => c.name);
  if (!cast.length || missing.length) {
    throw configurationError(
      `Upload a character reference image before generating video. Missing: ${missing.join(", ") || "no characters"}.`,
    );
  }
  return { cast, portraits: portraits.map((p) => p!), fingerprint: resolved.fingerprint };
}

export async function ensureSceneStartingImage(input: {
  projectId: string;
  runId?: string;
  scene: Scene;
  characters: Character[];
  locations: Location[];
  blueprintTone: string | null;
  outputRoot: string;
}): Promise<SceneStartingImage> {
  const { projectId, scene, outputRoot } = input;
  const { cast, portraits, fingerprint } = await sceneReferences(projectId, scene, input.characters);
  const referencePaths = portraits.map((p) => resolve(outputRoot, p.uri.slice("asset:///".length)));
  await Promise.all(referencePaths.map((path) => access(path)));

  const resolution = resolveImageGenerationProvider(portraits.length, {
    configuredProvider: "openai",
    imageMode: "strict",
    routeResolver: () => ({
      route: "edits",
      effectiveModel: serverEnv.OPENAI_IMAGE_CONDITIONED_MODEL?.trim() || DEFAULT_CONDITIONED_IMAGE_MODEL,
    }),
  });
  resolution.provider.validateConfiguration();
  const { provider: providerName, model, configurationFingerprint } = resolution.identity;

  const prompt = [
    "Opening frame of this scene. Keep faces and hands near the center.",
    `Scene: ${scene.sceneSummary ?? ""}`,
    scene.prompt ?? "",
    `Reference images, in order: ${cast.map((c, i) => `${i + 1}. ${c.name} (${c.role})`).join("; ")}.`,
    `Show exactly these characters: ${cast.map((c) => c.name).join(", ")}.`,
  ].join("\n");
  const cacheKey = stableHash({
    version: START_IMAGE_VERSION,
    sceneId: scene.id,
    prompt,
    fingerprint,
    provider: providerName,
    model,
    configurationFingerprint,
  });

  const previous = await prisma.asset.findMany({
    where: { ownerType: "scene", ownerId: scene.id, assetType: "scene_still" },
    orderBy: { version: "desc" },
  });
  let asset = previous.find(
    (a) => a.status === "ready" && (a.metadata as { cacheKey?: string } | null)?.cacheKey === cacheKey,
  );
  if (asset) {
    const exists = await access(resolve(outputRoot, asset.uri.slice("asset:///".length))).then(() => true, () => false);
    if (!exists) asset = undefined;
  }

  if (!asset) {
    const version = (previous[0]?.version ?? 0) + 1;
    const call = { projectId, scopeId: scene.id, capability: "image" };
    const out = await runPaidAttempt({ ...call, provider: providerName, model, requestKey: cacheKey }, () =>
      resolution.provider.generate({
        projectId,
        scene,
        prompt,
        variant: "primary",
        attempt: version,
        outputRoot,
        continuity: {
          blueprintTone: input.blueprintTone,
          characters: cast.map((c) => ({
            name: c.name,
            role: c.role,
            ageRange: c.ageRange,
            appearanceTraits: c.appearanceTraits,
            wardrobeTraits: c.wardrobeTraits,
          })),
          locations: input.locations.map((l) => ({
            name: l.name,
            description: l.description,
            visualTraits: l.visualTraits,
          })),
        },
        characterReferenceContext: { fingerprint, portraits },
        referenceImageAbsolutePaths: referencePaths,
      }),
    );
    const motion = (scene.motionPlan ?? {}) as { promptVersion?: number; fallbackVariant?: string };
    const metadata: Record<string, unknown> = {
      sceneId: scene.id,
      assetType: "scene_still",
      role: "video_starting_image",
      cacheKey,
      stageName: "media_generation",
      providerIdentity: out.provider,
      modelIdentity: out.model,
      generationSource: out.generationSource,
      generationModel: out.generationModel,
      generationAttempt: version,
      promptVersion: motion.promptVersion ?? null,
      fallbackVariant: motion.fallbackVariant ?? null,
      characterReferenceFingerprint: fingerprint,
      characterReferenceAssetIds: portraits.map((p) => p.assetId),
      ...out.compatibilityMetadata,
      width: out.width,
      height: out.height,
      format: out.format,
    };
    const validation = await validateGeneratedMedia({
      outputRoot,
      sceneId: scene.id,
      uri: out.uri,
      metadata: { ...metadata, status: "ready" },
    });
    const status = validation.ok ? ("ready" as const) : ("failed" as const);
    if (validation.ok) {
      await prisma.asset.updateMany({
        where: { ownerType: "scene", ownerId: scene.id, assetType: "scene_still", status: "ready" },
        data: { status: "superseded" },
      });
    }
    asset = await prisma.asset.create({
      data: {
        projectId,
        ownerType: "scene",
        ownerId: scene.id,
        assetType: "scene_still",
        uri: out.uri,
        version,
        status,
        metadata: { ...metadata, status, validationChecks: validation.checks } as object,
      },
    });
    if (!validation.ok) {
      await rejectPaidResult(call, validation.failureReason ?? "validation failed");
      throw new PerformanceVideoError(
        `Scene starting image failed validation: ${validation.failureReason}`,
        PerformanceVideoFailureCode.OUTPUT_VALIDATION,
      );
    }
  }
  await prisma.sceneActiveAsset.upsert({
    where: { sceneId_assetType: { sceneId: scene.id, assetType: "scene_still" } },
    create: { sceneId: scene.id, assetType: "scene_still", assetId: asset.id },
    update: { assetId: asset.id },
  });

  // The video provider gets a small 9:16 copy; the original stays as the recorded asset.
  const source = resolve(outputRoot, asset.uri.slice("asset:///".length));
  const framePath = `${source}.start-720x1280.jpg`;
  const scaled = await runFfmpeg([
    "-i",
    source,
    "-vf",
    "scale=720:1280:force_original_aspect_ratio=increase,crop=720:1280",
    "-frames:v",
    "1",
    "-q:v",
    "2",
    framePath,
  ]);
  if (!scaled.ok) {
    throw new PerformanceVideoError(
      `Scene starting image could not be prepared for video: ${scaled.failureReason}`,
      PerformanceVideoFailureCode.OUTPUT_VALIDATION,
    );
  }

  return {
    frame: { uri: `${asset.uri}.start-720x1280.jpg`, absolutePath: framePath, identity: `${asset.id}:v${asset.version}` },
    provenance: {
      assetId: asset.id,
      version: asset.version,
      provider: providerName,
      model,
      cacheKey,
      characterReferenceAssetIds: portraits.map((p) => p.assetId),
    },
  };
}
