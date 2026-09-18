import { mkdir, rm, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import test from "node:test";
import assert from "node:assert/strict";
import { prisma } from "../lib/prisma.js";
import { assetRootAbsolutePath } from "../config/env.js";
import { ImageProviderError, type ImageGenerationProvider } from "../providers/image-generation.js";
import type { ImageProviderResolution } from "../providers/image-generation-registry.js";
import { runMediaGenerationForProject } from "./run-media-generation.js";

function fakeImageProvider(failSceneId: { value: string | null }): {
  provider: ImageGenerationProvider;
  calls: string[];
} {
  const calls: string[] = [];
  const provider: ImageGenerationProvider = {
    metadata: {
      identity: {
        capability: "image_generation",
        provider: "integration-test",
        model: "deterministic-svg-v1",
      },
      supports: {
        conditionedReferences: false,
        asynchronousJobs: false,
        costMetadata: false,
      },
    },
    validateConfiguration() {},
    async generate(request) {
      calls.push(`${request.scene.id}:${request.attempt}:${request.variant}`);
      if (request.scene.id === failSceneId.value) {
        throw new ImageProviderError(
          "deterministic integration failure",
          "retryable_generation_failure",
        );
      }

      const relative = `${request.projectId}/scene-stills/${request.scene.id}-a${request.attempt}-${request.variant}.svg`;
      const absolute = resolve(request.outputRoot, relative);
      await mkdir(dirname(absolute), { recursive: true });
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1080" height="1920"><rect width="1080" height="1920" fill="#172033"/><text x="80" y="120">integration scene ${request.scene.id}</text></svg>`;
      await writeFile(absolute, svg, "utf8");

      return {
        uri: `asset:///${relative}`,
        width: 1080,
        height: 1920,
        format: "svg",
        bytes: Buffer.byteLength(svg),
        provider: "integration-test",
        model: "deterministic-svg-v1",
        validationPolicy: "standard",
        generationSource: "integration-test",
        generationModel: "deterministic-svg-v1",
      };
    },
  };
  return { provider, calls };
}

function providerResolution(provider: ImageGenerationProvider): ImageProviderResolution {
  return {
    provider,
    identity: provider.metadata.identity,
    legacySource: "heuristic",
  };
}

test("scene image generation persists, retries, selectively repairs, and reuses assets", async () => {
  const created = await prisma.project.create({
    data: {
      title: `scene-image-integration-${Date.now()}`,
      sourceStory: "Deterministic scene-image integration story",
      sourceLanguage: "en",
      targetLanguage: "en",
      mode: "illustrated",
      stylePreset: "cinematic",
      episodes: {
        create: {
          partNumber: 1,
          title: "Integration Episode",
          scenes: {
            create: [
              {
                sceneNumber: 1,
                prompt: "A quiet room",
                fallbackPrompt: "A quiet room, alternate framing",
                motionPlan: { shotType: "medium", cameraMove: "hold", emotionTag: "calm" },
              },
              {
                sceneNumber: 2,
                prompt: "A sudden reveal",
                fallbackPrompt: "A sudden reveal, alternate framing",
                motionPlan: { shotType: "close_up", cameraMove: "push_in", emotionTag: "tense" },
              },
            ],
          },
        },
      },
    },
    include: { episodes: { include: { scenes: true } } },
  });
  const scenes = created.episodes[0].scenes.sort((a, b) => a.sceneNumber - b.sceneNumber);
  const failedSceneId = { value: scenes[1].id as string | null };
  const fake = fakeImageProvider(failedSceneId);
  const resolver = () => providerResolution(fake.provider);

  try {
    const first = await runMediaGenerationForProject(created.id, { providerResolver: resolver });
    assert.equal(first.sceneCount, 2);
    assert.equal(first.failures.length, 1);
    assert.deepEqual(first.failures[0]?.sceneId, scenes[1].id);
    assert.equal(fake.calls.filter((call) => call.startsWith(`${scenes[0].id}:`)).length, 1);
    assert.equal(fake.calls.filter((call) => call.startsWith(`${scenes[1].id}:`)).length, 3);

    const firstSceneAssets = await prisma.asset.findMany({
      where: { ownerId: scenes[0].id, assetType: "scene_still" },
      orderBy: { version: "asc" },
    });
    const failedSceneAssets = await prisma.asset.findMany({
      where: { ownerId: scenes[1].id, assetType: "scene_still" },
      orderBy: { version: "asc" },
    });
    assert.equal(firstSceneAssets.length, 1);
    assert.equal(firstSceneAssets[0]?.status, "ready");
    assert.equal(firstSceneAssets[0]?.version, 1);
    assert.equal(failedSceneAssets.length, 3);
    assert.ok(failedSceneAssets.every((asset) => asset.status === "failed"));
    assert.deepEqual(
      failedSceneAssets.map((asset) => asset.version),
      [1, 2, 3],
    );
    const failedScene = await prisma.scene.findUnique({ where: { id: scenes[1].id } });
    assert.equal(failedScene?.status, "failed");

    const firstActive = await prisma.sceneActiveAsset.findMany({
      where: { sceneId: { in: scenes.map((scene) => scene.id) }, assetType: "scene_still" },
    });
    assert.equal(firstActive.length, 1);
    assert.equal(firstActive[0]?.sceneId, scenes[0].id);
    const untouchedAssetId = firstSceneAssets[0]?.id;

    failedSceneId.value = null;
    const repair = await runMediaGenerationForProject(created.id, {
      onlyFailedScenes: true,
      providerResolver: resolver,
    });
    assert.equal(repair.failures.length, 0);
    assert.equal(fake.calls.filter((call) => call.startsWith(`${scenes[0].id}:`)).length, 1);
    assert.equal(fake.calls.filter((call) => call.startsWith(`${scenes[1].id}:`)).length, 4);

    const repairedAssets = await prisma.asset.findMany({
      where: { ownerId: scenes[1].id, assetType: "scene_still" },
      orderBy: { version: "asc" },
    });
    assert.equal(repairedAssets.length, 4);
    assert.deepEqual(
      repairedAssets.map((asset) => asset.version),
      [1, 2, 3, 4],
    );
    assert.equal(repairedAssets[3]?.status, "ready");
    assert.equal(untouchedAssetId, firstSceneAssets[0]?.id);
    assert.equal(
      (await prisma.asset.findUnique({ where: { id: untouchedAssetId } }))?.status,
      "ready",
    );

    const repairedActive = await prisma.sceneActiveAsset.findMany({
      where: { sceneId: { in: scenes.map((scene) => scene.id) }, assetType: "scene_still" },
    });
    assert.equal(repairedActive.length, 2);
    assert.equal(
      repairedActive.find((active) => active.sceneId === scenes[1].id)?.assetId,
      repairedAssets[3]?.id,
    );

    const callsBeforeCacheRun = fake.calls.length;
    const cacheRun = await runMediaGenerationForProject(created.id, {
      providerResolver: resolver,
    });
    assert.equal(cacheRun.failures.length, 0);
    assert.equal(fake.calls.length, callsBeforeCacheRun);

    const readyAssets = await prisma.asset.findMany({
      where: {
        projectId: created.id,
        assetType: "scene_still",
        status: "ready",
      },
    });
    assert.equal(readyAssets.length, 2);
  } finally {
    await prisma.project.delete({ where: { id: created.id } });
    await rm(resolve(assetRootAbsolutePath(), created.id), { recursive: true, force: true });
  }
});