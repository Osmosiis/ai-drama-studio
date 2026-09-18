import { execFile } from "node:child_process";
import { mkdir, rm, stat } from "node:fs/promises";
import { promisify } from "node:util";
import assert from "node:assert/strict";
import test from "node:test";
import { prisma } from "../lib/prisma.js";
import { assetRootAbsolutePath } from "../config/env.js";
import { buildLegacyAudioCacheKey, stableHash } from "../lib/cache-key.js";
import {
  AudioProviderError,
  SPEECH_GENERATION_CAPABILITY,
  type SpeechGenerationProvider,
  type SpeechGenerationRequest,
} from "../providers/audio-generation.js";
import {
  resolveAudioGenerationProvider,
  withAudioFallback,
} from "../providers/audio-generation-registry.js";
import { buildSceneRenderPlan } from "../assembly/build-scene-render-plan.js";
import { runSubtitleGenerationForProject } from "../subtitle-generation/run-subtitle-generation.js";
import { runAudioGenerationForProject } from "./run-audio-generation.js";

const execFileAsync = promisify(execFile);

type Call = {
  sceneId: string;
  text: string;
  dialogue: string[];
  sourceLanguage: string;
  targetLanguage: string;
  voiceIdentity: string;
  spokenScript?: string;
  speechMarkup?: string;
  emotion?: string;
  speakingStyle?: string[];
  speakingPace?: string;
  speakingRate?: number;
  attempt: number;
  variant: "primary" | "fallback";
};

function deterministicAudioProvider(failingScene: {
  id: string | null;
  failure: "retryable" | "non_retryable";
}, providerName = "integration-audio"): {
  provider: SpeechGenerationProvider;
  calls: Call[];
} {
  const calls: Call[] = [];
  const modelName = providerName === "integration-audio"
    ? "deterministic-tts-v1"
    : `deterministic-tts-v1-${providerName}`;
  const configFingerprint = providerName === "integration-audio"
    ? "integration-audio-config-v1"
    : `${providerName}-config-v1`;
  const provider: SpeechGenerationProvider = {
    metadata: {
      identity: {
        capability: SPEECH_GENERATION_CAPABILITY,
        provider: providerName,
        model: modelName,
        configurationFingerprint: configFingerprint,
      },
      supports: {
        alignment: "segment",
        speechMarkup: false,
        multipleSpeakers: true,
        asynchronousJobs: false,
        costMetadata: true,
      },
    },
    validateConfiguration() {},
    async generate(request: SpeechGenerationRequest) {
      calls.push({
        sceneId: request.scene.id,
        text: request.text,
        dialogue: request.dialogue,
        sourceLanguage: request.sourceLanguage,
        targetLanguage: request.targetLanguage,
        voiceIdentity:
          request.voices.narrator.profile.canonicalId,
        spokenScript: request.spokenScript,
        speechMarkup: request.speechMarkup,
        emotion: request.emotion,
        speakingStyle: request.speakingStyle,
        speakingPace: request.speakingPace,
        speakingRate: request.speakingRate,
        attempt: request.attempt,
        variant: request.variant,
      });
      if (request.scene.id === failingScene.id) {
        throw new AudioProviderError(
          "deterministic integration failure",
          failingScene.failure === "retryable"
            ? "retryable_generation_failure"
            : "invalid_request",
          { provider: providerName },
        );
      }

      const durationSec = 2;
      const relative = `${request.projectId}/audio-mix/${request.scene.id}-a${request.attempt}-${request.variant}.wav`;
      const absolute = `${request.outputRoot}/${relative}`;
      await mkdir(`${request.outputRoot}/${request.projectId}/audio-mix`, { recursive: true });
      await execFileAsync("ffmpeg", [
        "-y",
        "-f",
        "lavfi",
        "-i",
        `sine=frequency=440:sample_rate=48000:duration=${durationSec}`,
        "-c:a",
        "pcm_s16le",
        absolute,
      ]);
      const bytes = (await stat(absolute)).size;
      return {
        uri: `asset:///${relative}`,
        bytes,
        format: "wav",
        durationSec,
        timing: {
          durationSec,
          alignment: "segment",
          segments: [{ startSec: 0, endSec: durationSec, text: request.text, speaker: "narrator" }],
        },
        provider: providerName,
        model: modelName,
        voiceIdentity:
          request.voices.narrator.profile.canonicalId,
        configurationFingerprint: configFingerprint,
        generationSource: "integration-audio",
        generationModel: modelName,
        cost: { amount: 0, currency: "USD", unit: "second" },
        provenance: {
          adapter: "deterministic-integration",
          voiceIdentity: request.voices.narrator.profile.canonicalId,
          selectedProviderMapping: request.voices.narrator.selectedProviderMapping,
        },
      };
    },
  };
  return { provider, calls };
}

async function writeDeterministicWave(outputRoot: string, relative: string): Promise<number> {
  const absolute = `${outputRoot}/${relative}`;
  await mkdir(`${outputRoot}/${relative.slice(0, relative.lastIndexOf("/"))}`, { recursive: true });
  await execFileAsync("ffmpeg", [
    "-y",
    "-f",
    "lavfi",
    "-i",
    "sine=frequency=440:sample_rate=48000:duration=2",
    "-c:a",
    "pcm_s16le",
    absolute,
  ]);
  return (await stat(absolute)).size;
}

test("audio generation persists, retries, selectively repairs, and reuses provider output", async () => {
  const created = await prisma.project.create({
    data: {
      title: `audio-generation-integration-${Date.now()}`,
      sourceStory: "Deterministic audio integration story",
      sourceLanguage: "fr",
      targetLanguage: "en",
      mode: "illustrated",
      stylePreset: "cinematic",
      characters: {
        create: {
          name: "Lead",
          role: "protagonist",
          appearanceTraits: { color: "blue" },
          wardrobeTraits: { style: "formal" },
          personalityTraits: { trait: "steady" },
          voiceProfile: {
            voiceId: "character-lead-v1",
            provider: "integration-audio",
            model: "deterministic-tts-v1",
          },
        },
      },
      episodes: {
        create: {
          partNumber: 1,
          title: "Audio Integration Episode",
          scenes: {
            create: [
              {
                sceneNumber: 1,
                audioPlan: {
                  narration: "Bonjour, bienvenue dans cette scène.",
                  dialogue: ["We begin.", "Stay close."],
                  sourceLanguage: "fr",
                  targetLanguage: "en",
                  estimatedDurationSec: 2,
                  spokenScript: "Bonjour, bienvenue dans cette scène.",
                   speechMarkup: "delivery-v1",
                   emotionTag: "tension",
                   speakingStyle: ["intimate"],
                   speakingRate: 0.9,
                    deliveryMarkup: {
                     segments: [{ deliveryMarkup: { pace: "slow" } }],
                  },
                },
                subtitlePlan: {
                  lines: ["Bonjour, bienvenue.", "We begin."],
                  language: "en",
                },
              },
              {
                sceneNumber: 2,
                audioPlan: {
                  narration: "The door opens and the room falls silent.",
                  dialogue: ["Who is there?"],
                  sourceLanguage: "fr",
                  targetLanguage: "en",
                  estimatedDurationSec: 2,
                  spokenScript: "The door opens and the room falls silent.",
                },
                subtitlePlan: { lines: ["The door opens.", "Who is there?"], language: "en" },
              },
            ],
          },
        },
      },
    },
    include: { episodes: { include: { scenes: true } } },
  });
  const scenes = created.episodes[0].scenes.sort((a, b) => a.sceneNumber - b.sceneNumber);
  const failingScene = {
    id: scenes[1].id as string | null,
    failure: "retryable" as "retryable" | "non_retryable",
  };
  const fake = deterministicAudioProvider(failingScene);
  const providerResolver = () =>
    resolveAudioGenerationProvider({
      configuredProvider: "heuristic",
      heuristicFactory: () => fake.provider,
      legacyAudioCache: {
        provider: "heuristic",
        model: "heuristic-audio-json-v1",
        buildCacheKey: buildLegacyAudioCacheKey,
      },
    });

  try {
    const outputRoot = assetRootAbsolutePath();
    const preExistingRelative = `${created.id}/audio-mix/${scenes[0].id}-legacy.wav`;
    const preExistingBytes = await writeDeterministicWave(outputRoot, preExistingRelative);
    const preExisting = await prisma.asset.create({
      data: {
        ownerType: "scene",
        ownerId: scenes[0].id,
        assetType: "audio_mix",
        uri: `asset:///${preExistingRelative}`,
        metadata: {
          sceneId: scenes[0].id,
          generationSource: "heuristic",
          generationModel: "local-audio-wave-v1",
          format: "wav",
          narrationChars: 36,
          dialogueCount: 2,
          generationAttempt: 1,
          promptVersion: null,
          fallbackVariant: null,
          status: "ready",
          bytes: preExistingBytes,
        },
        version: 1,
        status: "ready",
        projectId: created.id,
      },
    });
    await prisma.sceneActiveAsset.create({
      data: { sceneId: scenes[0].id, assetType: "audio_mix", assetId: preExisting.id },
    });
    const first = await runAudioGenerationForProject(created.id, { providerResolver });
    assert.equal(first.sceneCount, 2);
    assert.equal(first.failures.length, 1);
    assert.equal(first.failures[0]?.sceneId, scenes[1].id);

    const firstSceneCalls = fake.calls.filter((call) => call.sceneId === scenes[0].id);
    const failedSceneCalls = fake.calls.filter((call) => call.sceneId === scenes[1].id);
    assert.equal(firstSceneCalls.length, 1);
    assert.equal(failedSceneCalls.length, 3);
    assert.deepEqual(
      firstSceneCalls[0],
      {
        sceneId: scenes[0].id,
        text: "Bonjour, bienvenue dans cette scène.",
        dialogue: ["We begin.", "Stay close."],
        sourceLanguage: "fr",
        targetLanguage: "en",
        voiceIdentity: "narrator",
         spokenScript: "Bonjour, bienvenue dans cette scène.",
         speechMarkup: "delivery-v1",
         emotion: "tension",
         speakingStyle: ["intimate"],
         speakingPace: "slow",
         speakingRate: 0.9,
        attempt: 1,
        variant: "primary",
      },
    );
    assert.deepEqual(
      failedSceneCalls.map((call) => call.variant),
      ["primary", "fallback", "fallback"],
    );
    assert.equal(failedSceneCalls[1]?.voiceIdentity, failedSceneCalls[0]?.voiceIdentity);

    const firstSceneAssets = await prisma.asset.findMany({
      where: { ownerId: scenes[0].id, assetType: "audio_mix" },
      orderBy: { version: "asc" },
    });
    const failedSceneAssets = await prisma.asset.findMany({
      where: { ownerId: scenes[1].id, assetType: "audio_mix" },
      orderBy: { version: "asc" },
    });
    assert.equal(firstSceneAssets.length, 2);
    assert.equal(firstSceneAssets[0]?.id, preExisting.id);
    assert.equal(firstSceneAssets[0]?.status, "superseded");
    assert.equal(firstSceneAssets[0]?.version, 1);
    assert.equal(firstSceneAssets[1]?.status, "ready");
    assert.equal(firstSceneAssets[1]?.version, 2);
    assert.deepEqual(
      failedSceneAssets.map((asset) => asset.version),
      [1, 2, 3],
    );
    assert.ok(failedSceneAssets.every((asset) => asset.status === "failed"));
    const firstMetadata = firstSceneAssets[1]?.metadata as Record<string, unknown>;
    assert.equal(firstMetadata.providerIdentity, "integration-audio");
    assert.equal(firstMetadata.modelIdentity, "deterministic-tts-v1");
    assert.equal(firstMetadata.providerConfigurationFingerprint, "integration-audio-config-v1");
    assert.equal(firstMetadata.voiceIdentity, "narrator");
    assert.equal(firstMetadata.generationSource, "integration-audio");
    assert.equal(firstMetadata.durationSec, 2);
    assert.deepEqual(firstMetadata.timing, {
      durationSec: 2,
      alignment: "segment",
      segments: [{ startSec: 0, endSec: 2, text: "Bonjour, bienvenue dans cette scène.", speaker: "narrator" }],
    });
    assert.deepEqual(firstMetadata.providerProvenance, {
      adapter: "deterministic-integration",
      voiceIdentity: "narrator",
    });

    const initialActive = await prisma.sceneActiveAsset.findMany({
      where: { sceneId: { in: scenes.map((scene) => scene.id) }, assetType: "audio_mix" },
    });
    assert.equal(initialActive.length, 1);
    assert.equal(initialActive[0]?.sceneId, scenes[0].id);
    const untouchedAssetId = firstSceneAssets[1]?.id;

    failingScene.id = null;
    const repair = await runAudioGenerationForProject(created.id, {
      onlyFailedScenes: true,
      providerResolver,
    });
    assert.equal(repair.failures.length, 0);
    assert.equal(fake.calls.filter((call) => call.sceneId === scenes[0].id).length, 1);
    assert.equal(fake.calls.filter((call) => call.sceneId === scenes[1].id).length, 4);

    const repairedAssets = await prisma.asset.findMany({
      where: { ownerId: scenes[1].id, assetType: "audio_mix" },
      orderBy: { version: "asc" },
    });
    assert.deepEqual(
      repairedAssets.map((asset) => asset.version),
      [1, 2, 3, 4],
    );
    assert.equal(repairedAssets[3]?.status, "ready");
    assert.equal(
      (await prisma.sceneActiveAsset.findUnique({
        where: { sceneId_assetType: { sceneId: scenes[1].id, assetType: "audio_mix" } },
      }))?.assetId,
      repairedAssets[3]?.id,
    );
    assert.equal(
      (await prisma.asset.findUnique({ where: { id: untouchedAssetId } }))?.status,
      "ready",
    );

    const legacyAsset = await prisma.asset.findUniqueOrThrow({ where: { id: untouchedAssetId } });
    const legacyCacheKey = buildLegacyAudioCacheKey({
      stageName: "audio_generation",
      sceneId: scenes[0].id,
      continuityHash: stableHash(null),
      motionPlanHash: stableHash(null),
      fallbackVariant: null,
      promptVersion: null,
      audioPlanHash: stableHash(scenes[0].audioPlan),
      upstreamActiveAssetHash: stableHash({
        uri: null,
        metadata: null,
        outputPipeline: "illustrated_cinematic",
      }),
    });
    const legacyMetadata = legacyAsset.metadata as Record<string, unknown>;
    await prisma.asset.update({
      where: { id: legacyAsset.id },
      data: {
        metadata: {
          ...legacyMetadata,
          cacheKey: legacyCacheKey,
          routingCacheKey: legacyCacheKey,
          generationSource: "heuristic",
          generationModel: "local-audio-wave-v1",
          providerIdentity: "heuristic",
          modelIdentity: "heuristic-audio-json-v1",
        },
      },
    });
    await prisma.sceneActiveAsset.delete({
      where: { sceneId_assetType: { sceneId: scenes[0].id, assetType: "audio_mix" } },
    });
    const callsBeforeLegacyRelink = fake.calls.length;
    const legacyRun = await runAudioGenerationForProject(created.id, { providerResolver });
    assert.equal(legacyRun.failures.length, 0);
    assert.equal(fake.calls.length, callsBeforeLegacyRelink);
    assert.equal(
      (await prisma.sceneActiveAsset.findUnique({
        where: { sceneId_assetType: { sceneId: scenes[0].id, assetType: "audio_mix" } },
      }))?.assetId,
      legacyAsset.id,
    );

    failingScene.id = scenes[1].id;
    failingScene.failure = "non_retryable";
    await prisma.scene.update({ where: { id: scenes[1].id }, data: { status: "failed" } });
    const callsBeforeNonRetryable = fake.calls.length;
    const nonRetryableRun = await runAudioGenerationForProject(created.id, {
      onlyFailedScenes: true,
      providerResolver,
    });
    assert.equal(nonRetryableRun.failures.length, 1);
    assert.equal(fake.calls.length, callsBeforeNonRetryable + 1);
    const nonRetryableAsset = await prisma.asset.findFirstOrThrow({
      where: { ownerId: scenes[1].id, assetType: "audio_mix", status: "failed" },
      orderBy: { version: "desc" },
    });
    const nonRetryableMetadata = nonRetryableAsset.metadata as Record<string, unknown>;
    assert.deepEqual(nonRetryableMetadata.providerFailure, {
      code: "invalid_request",
      retryable: false,
      provider: "integration-audio",
      providerCode: null,
    });
    const nonRetryableEvent = await prisma.pipelineEvent.findFirstOrThrow({
      where: {
        projectId: created.id,
        stage: "audio_generation",
        level: "error",
        message: "Audio generation attempt failed",
        payload: { path: ["sceneId"], equals: scenes[1].id },
      },
      orderBy: { createdAt: "desc" },
    });
    assert.deepEqual((nonRetryableEvent.payload as Record<string, unknown>).providerFailure, {
      code: "invalid_request",
      retryable: false,
      provider: "integration-audio",
      providerCode: null,
    });

    const subtitleResult = await runSubtitleGenerationForProject(created.id);
    assert.equal(subtitleResult.failures.length, 0);
    const subtitleActive = await prisma.sceneActiveAsset.findUniqueOrThrow({
      where: { sceneId_assetType: { sceneId: scenes[0].id, assetType: "subtitle_track" } },
    });
    const subtitleAsset = await prisma.asset.findUniqueOrThrow({ where: { id: subtitleActive.assetId } });
    const scene = await prisma.scene.findUniqueOrThrow({ where: { id: scenes[0].id } });
    const activeAudio = await prisma.sceneActiveAsset.findUniqueOrThrow({
      where: { sceneId_assetType: { sceneId: scenes[0].id, assetType: "audio_mix" } },
    });
    const audioAsset = await prisma.asset.findUniqueOrThrow({ where: { id: activeAudio.assetId } });
    const visualAsset = {
      ...audioAsset,
      id: `${audioAsset.id}-visual`,
      assetType: "scene_still" as const,
      uri: audioAsset.uri.replace(/\.wav$/, ".png"),
    };
    const renderPlan = buildSceneRenderPlan({
      outputRoot,
      scene,
      stillAsset: visualAsset,
      audioAsset,
      subtitleAsset,
    });
    assert.equal(renderPlan.audioAbsPath, `${outputRoot}/${audioAsset.uri.slice("asset:///".length)}`);
    assert.match(renderPlan.subtitleAbsPath, /\.vtt$/);
    assert.equal(renderPlan.durationSecHint, 2);

    const callsBeforeCacheRun = fake.calls.length;
    const cacheRun = await runAudioGenerationForProject(created.id, { providerResolver });
    assert.equal(cacheRun.failures.length, 0);
    assert.equal(fake.calls.length, callsBeforeCacheRun);
    assert.equal(
      (await prisma.sceneActiveAsset.findUnique({
        where: { sceneId_assetType: { sceneId: scenes[0].id, assetType: "audio_mix" } },
      }))?.assetId,
      untouchedAssetId,
    );
  } finally {
    await prisma.project.delete({ where: { id: created.id } });
    await rm(`${assetRootAbsolutePath()}/${created.id}`, { recursive: true, force: true });
  }
});

test("audio registry fallback persists actual fallback provenance and reuses its cache", async () => {
  const created = await prisma.project.create({
    data: {
      title: `audio-fallback-integration-${Date.now()}`,
      sourceStory: "Deterministic fallback story",
      sourceLanguage: "en",
      targetLanguage: "en",
      mode: "illustrated",
      stylePreset: "cinematic",
      episodes: {
        create: {
          partNumber: 1,
          title: "Fallback Episode",
          scenes: {
            create: {
              sceneNumber: 1,
              audioPlan: {
                narration: "Fallback narration.",
                dialogue: [],
                estimatedDurationSec: 2,
                spokenScript: "Fallback narration.",
              },
            },
          },
        },
      },
    },
    include: { episodes: { include: { scenes: true } } },
  });
  const scene = created.episodes[0].scenes[0];
  const primary = deterministicAudioProvider(
    { id: scene.id, failure: "retryable" },
    "integration-primary",
  );
  const fallback = deterministicAudioProvider(
    { id: null, failure: "retryable" },
    "integration-fallback",
  );
  const providerResolver = () =>
    resolveAudioGenerationProvider({
      configuredProvider: "heuristic",
      heuristicFactory: () => withAudioFallback(primary.provider, fallback.provider),
    });

  try {
    const first = await runAudioGenerationForProject(created.id, { providerResolver });
    assert.equal(first.failures.length, 0);
    assert.equal(primary.calls.length, 1);
    assert.equal(fallback.calls.length, 1);
    const active = await prisma.sceneActiveAsset.findUniqueOrThrow({
      where: { sceneId_assetType: { sceneId: scene.id, assetType: "audio_mix" } },
    });
    const asset = await prisma.asset.findUniqueOrThrow({ where: { id: active.assetId } });
    const metadata = asset.metadata as Record<string, unknown>;
    assert.equal(metadata.providerIdentity, "integration-fallback");
    assert.equal(metadata.modelIdentity, "deterministic-tts-v1-integration-fallback");
    assert.deepEqual((metadata.providerProvenance as Record<string, unknown>).routing, {
      route: "fallback",
      primaryProvider: "integration-primary",
      primaryFailure: {
        code: "retryable_generation_failure",
        retryable: true,
        provider: "integration-primary",
        providerCode: null,
        message: "deterministic integration failure",
      },
    });

    const callsBeforeCache = primary.calls.length + fallback.calls.length;
    const second = await runAudioGenerationForProject(created.id, { providerResolver });
    assert.equal(second.failures.length, 0);
    assert.equal(primary.calls.length + fallback.calls.length, callsBeforeCache);
  } finally {
    await prisma.project.delete({ where: { id: created.id } });
    await rm(`${assetRootAbsolutePath()}/${created.id}`, { recursive: true, force: true });
  }
});