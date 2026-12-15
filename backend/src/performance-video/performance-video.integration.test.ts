import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { assetRootAbsolutePath } from "../config/env.js";
import { prisma } from "../lib/prisma.js";
import { buildSceneRenderPlanForPerformance } from "../assembly/build-scene-render-plan.js";
import { runMediaGenerationForProject } from "../media-generation/run-media-generation.js";
import {
  VIDEO_GENERATION_CAPABILITY,
  VideoProviderError,
  type VideoGenerationOutcome,
  type VideoGenerationProvider,
  type VideoGenerationRequest,
} from "../providers/video-generation.js";
import { resolveVideoGenerationProvider } from "../providers/video-generation-registry.js";
import { runPerformanceGenerationForProject } from "./run-performance-generation.js";
import { PerformanceVideoError } from "./performance-video-errors.js";

const execFileAsync = promisify(execFile);

let cachedValidMp4: Buffer | null = null;

async function getValidTinyMp4(): Promise<Buffer> {
  if (cachedValidMp4) return cachedValidMp4;
  const outPath = resolve(tmpdir(), `perf-video-fixture-${process.pid}.mp4`);
  try {
    await execFileAsync("ffmpeg", [
      "-y",
      "-f",
      "lavfi",
      "-i",
      "color=c=navy:s=128x224:d=0.6",
      "-c:v",
      "libx264",
      "-pix_fmt",
      "yuv420p",
      "-movflags",
      "+faststart",
      outPath,
    ]);
    cachedValidMp4 = await readFile(outPath);
    return cachedValidMp4;
  } finally {
    await rm(outPath, { force: true });
  }
}

function makeDeterministicVideoProvider(options: {
  name: string;
  model?: string;
  configFp?: string;
  failMode?: (req: VideoGenerationRequest) => "retryable" | "non_retryable" | "corrupt" | null;
}): {
  provider: VideoGenerationProvider;
  calls: Array<{ sceneId: string; attempt: number; variant: string; aspectRatio?: string; refCount: number }>;
} {
  const calls: Array<{ sceneId: string; attempt: number; variant: string; aspectRatio?: string; refCount: number }> = [];
  const model = options.model ?? `${options.name}-v1`;
  const configFp = options.configFp ?? `${options.name}-cfg-v1`;

  const provider: VideoGenerationProvider = {
    metadata: {
      identity: {
        capability: VIDEO_GENERATION_CAPABILITY,
        provider: options.name,
        model,
        configurationFingerprint: configFp,
      },
      supports: {
        textToVideo: true,
        imageToVideo: true,
        referenceImages: true,
        aspectRatios: ["9:16"],
        durationRangeSec: { min: 4, max: 12 },
        audioGeneration: false,
        seed: true,
        motionControls: true,
        asynchronousJobs: true,
        polling: true,
        webhooks: false,
      },
    },
    validateConfiguration() {},
    async generate(request): Promise<VideoGenerationOutcome> {
      calls.push({
        sceneId: request.sceneId,
        attempt: request.attempt,
        variant: request.variant,
        aspectRatio: request.aspectRatio,
        refCount: request.referenceImageAssets?.length ?? 0,
      });

      const mode = options.failMode?.(request) ?? null;
      if (mode === "retryable") {
        throw new VideoProviderError("temporary provider outage", "provider_unavailable", {
          provider: options.name,
          retryable: true,
        });
      }
      if (mode === "non_retryable") {
        throw new VideoProviderError("invalid prompt payload", "invalid_request", {
          provider: options.name,
          retryable: false,
        });
      }

      const rel = `${request.projectId}/scene-performance/${request.sceneId}-${options.name}-a${request.attempt}-${request.variant}.mp4`;
      const abs = resolve(request.outputRoot, rel);
      await mkdir(dirname(abs), { recursive: true });
      const buf = mode === "corrupt" ? Buffer.from("not-a-valid-mp4") : await getValidTinyMp4();
      await writeFile(abs, buf);

      return {
        jobStatus: "succeeded",
        uri: `asset:///${rel}`,
        absolutePath: abs,
        bytes: buf.byteLength,
        format: "mp4",
        durationSec: 0.6,
        width: 128,
        height: 224,
        provider: options.name,
        model,
        configurationFingerprint: configFp,
        providerJobId: `${options.name}-job-${request.sceneId.slice(0, 6)}-${request.attempt}`,
        progress: 1,
        outputMetadata: { codec: "h264" },
        warnings: [],
        provenance: {
          capability: VIDEO_GENERATION_CAPABILITY,
          actualProducer: options.name,
          variant: request.variant,
        },
      };
    },
  };

  return { provider, calls };
}

test("performance video generation persists, validates, retries, selectively repairs, reuses cache, skips stills, and feeds assembly", async () => {
  const project = await prisma.project.create({
    data: {
      title: `perf-video-integration-${Date.now()}`,
      sourceStory: "A detective confronts a rival in a rain-soaked alley.",
      sourceLanguage: "en",
      targetLanguage: "en",
      mode: "short",
      outputPipeline: "performance_video",
      stylePreset: "cinematic",
      episodes: {
        create: {
          partNumber: 1,
          title: "Episode 1",
          scenes: {
            create: [
              {
                sceneNumber: 1,
                sceneSummary: "Detective enters the alley.",
                prompt: "Rainy alley entrance",
                motionPlan: { shotType: "medium", cameraMove: "push_in", emotionTag: "tense" },
                audioPlan: { estimatedDurationSec: 6 },
              },
              {
                sceneNumber: 2,
                sceneSummary: "Rival turns around under neon light.",
                prompt: "Neon confrontation",
                motionPlan: { shotType: "close_up", cameraMove: "hold", emotionTag: "shock" },
                audioPlan: { estimatedDurationSec: 6 },
              },
            ],
          },
        },
      },
    },
    include: { episodes: { include: { scenes: true } } },
  });

  const scenes = project.episodes[0].scenes.sort((a, b) => a.sceneNumber - b.sceneNumber);
  const outputRoot = assetRootAbsolutePath();

  try {
    // Create a character with a ready portrait reference to verify reference forwarding
    const character = await prisma.character.create({
      data: {
        projectId: project.id,
        name: "Detective Mara",
        role: "protagonist",
        appearanceTraits: { hair: "dark" },
        wardrobeTraits: { coat: "trench" },
        personalityTraits: { demeanor: "focused" },
        referenceAssetIds: [],
      },
    });
    const portraitAsset = await prisma.asset.create({
      data: {
        projectId: project.id,
        ownerType: "character",
        ownerId: character.id,
        assetType: "character_portrait",
        uri: `asset:///${project.id}/portraits/lead.png`,
        status: "ready",
        version: 1,
        metadata: {},
      },
    });
    await prisma.character.update({
      where: { id: character.id },
      data: { referenceAssetIds: [portraitAsset.id] },
    });

    // Performance-video pipeline skips scene_still generation
    const mediaSkip = await runMediaGenerationForProject(project.id);
    assert.equal(mediaSkip.source, "skipped_performance_pipeline");
    assert.equal(mediaSkip.assetCount, 0);

    // Production strict mode rejects stub provider, accepts injected deterministic provider
    await assert.rejects(
      () =>
        runPerformanceGenerationForProject(project.id, {
          providerResolver: () => resolveVideoGenerationProvider({ configuredProvider: "stub" }),
          isProductionOverride: true,
          modeOverride: "strict",
        }),
      (err: unknown) => err instanceof PerformanceVideoError,
    );

    let failScene2Mode: "retryable" | "corrupt" | null = "retryable";
    const fake = makeDeterministicVideoProvider({
      name: "det-video",
      failMode: (req) => (req.sceneId === scenes[1].id ? failScene2Mode : null),
    });

    const first = await runPerformanceGenerationForProject(project.id, {
      provider: fake.provider,
      maxRetries: 2,
      isProductionOverride: true,
      modeOverride: "strict",
    });

    assert.equal(first.sceneCount, 2);
    assert.equal(first.source, "det-video");
    assert.equal(first.failures.length, 1);
    assert.equal(first.failures[0]?.sceneId, scenes[1].id);

    // Verify scene 1 received 9:16 aspect ratio and character reference portrait
    const scene1Calls = fake.calls.filter((c) => c.sceneId === scenes[0].id);
    const scene2Calls = fake.calls.filter((c) => c.sceneId === scenes[1].id);
    assert.equal(scene1Calls.length, 1);
    assert.equal(scene1Calls[0]?.aspectRatio, "9:16");
    assert.equal(scene1Calls[0]?.refCount, 1);
    assert.equal(scene1Calls[0]?.variant, "primary");

    // Verify scene 2 retried (primary -> fallback) and persisted monotonic failed versions [1, 2]
    assert.deepEqual(
      scene2Calls.map((c) => c.variant),
      ["primary", "fallback"],
    );
    const scene2AssetsAfterFail = await prisma.asset.findMany({
      where: { ownerId: scenes[1].id, assetType: "scene_performance_video" },
      orderBy: { version: "asc" },
    });
    assert.deepEqual(
      scene2AssetsAfterFail.map((a) => [a.version, a.status]),
      [
        [1, "failed"],
        [2, "failed"],
      ],
    );

    // Verify scene 1 active asset & provenance metadata
    const scene1Assets = await prisma.asset.findMany({
      where: { ownerId: scenes[0].id, assetType: "scene_performance_video" },
      orderBy: { version: "asc" },
    });
    assert.equal(scene1Assets.length, 1);
    assert.equal(scene1Assets[0]?.status, "ready");
    const s1Meta = scene1Assets[0]?.metadata as Record<string, unknown>;
    assert.equal(s1Meta.capability, "video_generation");
    assert.equal(s1Meta.providerIdentity, "det-video");
    assert.equal(s1Meta.actualProducer, "det-video");
    assert.equal(s1Meta.jobStatus, "succeeded");
    assert.ok(typeof s1Meta.providerJobId === "string" && s1Meta.providerJobId.startsWith("det-video-job-"));
    assert.ok(typeof s1Meta.routeFingerprint === "string");
    assert.ok(typeof s1Meta.requestIdentity === "string");

    // Corrupt clip fails validation on selective repair
    failScene2Mode = "corrupt";
    const corruptRepair = await runPerformanceGenerationForProject(project.id, {
      provider: fake.provider,
      onlyFailedScenes: true,
      maxRetries: 1,
    });
    assert.equal(corruptRepair.failures.length, 1);
    assert.equal(corruptRepair.failures[0]?.code, "OUTPUT_VALIDATION");
    // Scene 1 remained completely untouched
    assert.equal(fake.calls.filter((c) => c.sceneId === scenes[0].id).length, 1);

    // Selective repair succeeds for scene 2 while leaving scene 1 untouched
    failScene2Mode = null;
    const repair = await runPerformanceGenerationForProject(project.id, {
      provider: fake.provider,
      onlyFailedScenes: true,
      maxRetries: 2,
    });
    assert.equal(repair.failures.length, 0);
    assert.equal(fake.calls.filter((c) => c.sceneId === scenes[0].id).length, 1);

    const scene2AssetsRepaired = await prisma.asset.findMany({
      where: { ownerId: scenes[1].id, assetType: "scene_performance_video" },
      orderBy: { version: "asc" },
    });
    assert.deepEqual(
      scene2AssetsRepaired.map((a) => [a.version, a.status]),
      [
        [1, "failed"],
        [2, "failed"],
        [3, "failed"],
        [4, "ready"],
      ],
    );

    const activeRows = await prisma.sceneActiveAsset.findMany({
      where: { sceneId: { in: scenes.map((s) => s.id) }, assetType: "scene_performance_video" },
    });
    assert.equal(activeRows.length, 2);
    assert.equal(
      activeRows.find((r) => r.sceneId === scenes[1].id)?.assetId,
      scene2AssetsRepaired[3]?.id,
    );

    // Cache reuse: running again makes ZERO provider calls
    const callsBeforeCache = fake.calls.length;
    const cacheRun = await runPerformanceGenerationForProject(project.id, {
      provider: fake.provider,
      maxRetries: 2,
    });
    assert.equal(cacheRun.failures.length, 0);
    assert.equal(fake.calls.length, callsBeforeCache);

    // Different model/provider config does NOT silently reuse previous provider's cache
    const altFake = makeDeterministicVideoProvider({ name: "det-video-v2", model: "det-v2" });
    const altRun = await runPerformanceGenerationForProject(project.id, {
      provider: altFake.provider,
      maxRetries: 1,
    });
    assert.equal(altRun.failures.length, 0);
    assert.equal(altFake.calls.length, 2);
    assert.equal(altRun.source, "det-video-v2");
    // Old ready asset for scene 1 was superseded and active pointer updated
    const s1Latest = await prisma.asset.findMany({
      where: { ownerId: scenes[0].id, assetType: "scene_performance_video" },
      orderBy: { version: "asc" },
    });
    assert.deepEqual(
      s1Latest.map((a) => [a.version, a.status]),
      [
        [1, "superseded"],
        [2, "ready"],
      ],
    );

    // Assembly compatibility: buildSceneRenderPlanForPerformance consumes active video asset
    const dummyAudio = await prisma.asset.create({
      data: {
        projectId: project.id,
        ownerType: "scene",
        ownerId: scenes[0].id,
        assetType: "audio_mix",
        uri: `asset:///${project.id}/audio/s1.wav`,
        status: "ready",
        version: 1,
        metadata: {},
      },
    });
    const dummySub = await prisma.asset.create({
      data: {
        projectId: project.id,
        ownerType: "scene",
        ownerId: scenes[0].id,
        assetType: "subtitle_track",
        uri: `asset:///${project.id}/subs/s1.srt`,
        status: "ready",
        version: 1,
        metadata: {},
      },
    });
    const renderPlan = buildSceneRenderPlanForPerformance({
      outputRoot,
      scene: scenes[0],
      performanceVideoAsset: s1Latest[1]!,
      audioAsset: dummyAudio,
      subtitleAsset: dummySub,
    });
    assert.equal(renderPlan.visualSource, "performance_video");
    assert.equal(renderPlan.stillAsset.id, s1Latest[1]!.id);
    assert.ok(renderPlan.stillAbsPath.endsWith(".mp4"));
  } finally {
    await prisma.project.delete({ where: { id: project.id } });
    await rm(resolve(outputRoot, project.id), { recursive: true, force: true });
  }
});

test("performance video fallback attributes actual fallback producer, stops on non-retryable, and enforces budget", async () => {
  const project = await prisma.project.create({
    data: {
      title: `perf-video-fallback-${Date.now()}`,
      sourceStory: "A chase across rooftops at dusk.",
      sourceLanguage: "en",
      targetLanguage: "en",
      mode: "short",
      outputPipeline: "performance_video",
      stylePreset: "cinematic",
      episodes: {
        create: {
          partNumber: 1,
          title: "Episode 1",
          scenes: {
            create: [
              {
                sceneNumber: 1,
                sceneSummary: "Hero leaps between roofs.",
                prompt: "Rooftop leap",
                motionPlan: { shotType: "wide", cameraMove: "track", emotionTag: "urgent" },
              },
              {
                sceneNumber: 2,
                sceneSummary: "Landing on gravel.",
                prompt: "Gravel landing",
                motionPlan: { shotType: "close_up", cameraMove: "hold", emotionTag: "tense" },
              },
            ],
          },
        },
      },
    },
    include: { episodes: { include: { scenes: true } } },
  });

  const scenes = project.episodes[0].scenes.sort((a, b) => a.sceneNumber - b.sceneNumber);
  const outputRoot = assetRootAbsolutePath();

  try {
    // Scene 1: primary fails retryably -> attempt 1 fails -> attempt 2 routes to fallback provider
    // Scene 2: primary fails non-retryably -> stops after 1 attempt, never invokes fallback
    const primary = makeDeterministicVideoProvider({
      name: "primary-vid",
      failMode: (req) => (req.sceneId === scenes[0].id ? "retryable" : "non_retryable"),
    });
    const fallback = makeDeterministicVideoProvider({
      name: "fallback-vid",
    });

    const run = await runPerformanceGenerationForProject(project.id, {
      provider: primary.provider,
      fallbackProvider: fallback.provider,
      maxRetries: 2,
    });

    assert.equal(run.failures.length, 1);
    assert.equal(run.failures[0]?.sceneId, scenes[1].id);
    assert.equal(run.failures[0]?.code, "invalid_request");
    assert.equal(run.source, "fallback-vid");

    // Scene 1 tried primary twice (attempt 1 primary, attempt 2 fallback -> fell back to fallback-vid)
    assert.equal(primary.calls.filter((c) => c.sceneId === scenes[0].id).length, 2);
    assert.equal(fallback.calls.filter((c) => c.sceneId === scenes[0].id).length, 1);
    assert.equal(fallback.calls[0]?.variant, "fallback");

    // Scene 2 stopped on non-retryable after 1 primary attempt and 0 fallback calls
    assert.equal(primary.calls.filter((c) => c.sceneId === scenes[1].id).length, 1);
    assert.equal(fallback.calls.filter((c) => c.sceneId === scenes[1].id).length, 0);

    const s1Ready = await prisma.asset.findFirst({
      where: { ownerId: scenes[0].id, assetType: "scene_performance_video", status: "ready" },
    });
    assert.ok(s1Ready);
    const meta = s1Ready.metadata as Record<string, unknown>;
    assert.equal(meta.providerIdentity, "fallback-vid");
    assert.equal(meta.modelIdentity, "fallback-vid-v1");
    assert.equal(meta.actualProducer, "fallback-vid");
    assert.equal(meta.fallbackReason, "temporary provider outage");
    const routing = (meta.provenance as Record<string, unknown>).routing as Record<string, unknown>;
    assert.equal(routing.route, "fallback");
    assert.equal(routing.routeFingerprint, meta.routeFingerprint);

    // Same primary+fallback route reuses cache with 0 provider calls
    const primaryBefore = primary.calls.length;
    const fallbackBefore = fallback.calls.length;
    const reuse = await runPerformanceGenerationForProject(project.id, {
      provider: primary.provider,
      fallbackProvider: fallback.provider,
      maxRetries: 2,
    });
    // Scene 1 reused cache (0 calls); scene 2 was still failed so attempted 1 non-retryable call
    assert.equal(primary.calls.filter((c) => c.sceneId === scenes[0].id).length, 2);
    assert.equal(fallback.calls.length, fallbackBefore);
    assert.equal(primary.calls.length, primaryBefore + 1);
    assert.equal(reuse.failures.length, 1);

    // Budget blocking prevents provider execution
    const blockedRun = await runPerformanceGenerationForProject(project.id, {
      provider: fallback.provider,
      budgetPolicy: {
        maxAttemptsPerRun: 0,
        maxAttemptsPerScene: 0,
        maxAttemptsPerStage: 0,
        maxRepairCyclesPerRun: 0,
        maxRepeatedFailurePerSceneClass: 0,
        softLimitRatio: 0.8,
        estimatedCostCeilingUsd: 0,
      },
    });
    assert.equal(blockedRun.failures.length, 2);
    assert.ok(blockedRun.failures.every((f) => f.reason === "Blocked by budget policy"));
  } finally {
    await prisma.project.delete({ where: { id: project.id } });
    await rm(resolve(outputRoot, project.id), { recursive: true, force: true });
  }
});
