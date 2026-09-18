import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { Scene } from "@prisma/client";
import {
  AudioProviderError,
  normalizeAudioProviderError,
  shouldRetryAudioProviderError,
  type SpeechGenerationProvider,
  type SpeechGenerationRequest,
} from "./audio-generation.js";
import { HeuristicSpeechGenerationAdapter } from "../audio-generation/adapters/heuristic-speech-generation-adapter.js";
import { withAudioFallback } from "./audio-generation-registry.js";
import { buildLegacyAudioCacheKey, buildSceneCacheKey } from "../lib/cache-key.js";

const scene = {
  id: "00000000-0000-0000-0000-000000000021",
  motionPlan: null,
} as unknown as Scene;

function request(outputRoot: string): SpeechGenerationRequest {
  return {
    outputRoot,
    projectId: "00000000-0000-0000-0000-000000000022",
    scene,
    text: "A measured narration line.",
    dialogue: ["A reply."],
    sourceLanguage: "en",
    targetLanguage: "en",
    voices: {
      narrator: {
        profile: {
          canonicalId: "narrator-stable-v1",
          language: "en",
          styleTags: ["intimate"],
        },
        selectedProviderMapping: {
          provider: "heuristic",
          providerVoiceId: "narrator-stable-v1",
          model: "heuristic-narrator-v1",
        },
      },
      characters: [
        {
          profile: { canonicalId: "character-1", displayName: "Hero", role: "hero", language: "en" },
          selectedProviderMapping: {
            provider: "heuristic",
            providerVoiceId: "provider-character-1",
            fallbackProviderVoiceIds: ["provider-character-2"],
          },
        },
      ],
    },
    narratorRole: "mixed",
    speakingStyle: ["intimate"],
    emotion: "calm",
    speakingRate: 1,
    outputFormat: "wav",
    targetDurationSec: 2,
    attempt: 1,
    variant: "primary",
  };
}

test("heuristic speech adapter preserves WAV output and normalized timing", async () => {
  const outputRoot = await mkdtemp(join(tmpdir(), "ai-drama-audio-"));
  const provider = new HeuristicSpeechGenerationAdapter();
  const result = await provider.generate(request(outputRoot));

  assert.equal(provider.metadata.identity.capability, "speech_generation");
  assert.equal(provider.metadata.supports.alignment, "none");
  assert.equal(result.provider, "heuristic");
  assert.equal(result.model, "local-audio-wave-v1");
  assert.equal(result.format, "wav");
  assert.equal(result.durationSec, 2);
  assert.deepEqual(result.timing, { durationSec: 2, alignment: "none" });
  assert.equal(result.voiceIdentity, "narrator-stable-v1");
  assert.equal(result.provenance?.engineVoiceIdentity, "narrator-stable-v1");
  assert.equal(
    (result.provenance?.selectedProviderMapping as { provider?: string })?.provider,
    "heuristic",
  );
  const typedVoices = result.provenance?.voices as {
    narrator: { profile: { canonicalId: string } };
    characters: Array<{
      profile: { canonicalId: string };
      selectedProviderMapping?: { providerVoiceId?: string; fallbackProviderVoiceIds?: string[] };
    }>;
  };
  assert.equal(typedVoices.narrator.profile.canonicalId, "narrator-stable-v1");
  assert.equal(typedVoices.characters[0]?.profile.canonicalId, "character-1");
  assert.equal(typedVoices.characters[0]?.selectedProviderMapping?.providerVoiceId, "provider-character-1");
  assert.deepEqual(typedVoices.characters[0]?.selectedProviderMapping?.fallbackProviderVoiceIds, [
    "provider-character-2",
  ]);
});

test("audio provider errors normalize retryability and preserve categories", () => {
  const timeout = normalizeAudioProviderError(new Error("provider timeout"), "fake");
  assert.equal(timeout.code, "timeout");
  assert.equal(timeout.retryable, true);
  assert.equal(timeout.provider, "fake");

  const invalid = normalizeAudioProviderError(new Error("400 invalid voice"), "fake");
  assert.equal(invalid.code, "invalid_request");
  assert.equal(invalid.retryable, false);
});

test("audio fallback uses only retryable failures and attributes fallback output", async () => {
  const seenMappings: unknown[] = [];
  const makeProvider = (
    provider: string,
    failure?: AudioProviderError,
    configurationFingerprint?: string,
  ): SpeechGenerationProvider => ({
    metadata: {
      identity: { capability: "speech_generation", provider, model: `${provider}-v1`, configurationFingerprint },
      supports: {
        alignment: "none",
        speechMarkup: false,
        multipleSpeakers: true,
        asynchronousJobs: false,
        costMetadata: false,
      },
    },
    validateConfiguration() {},
    async generate(input) {
      seenMappings.push({
        narrator: input.voices.narrator.selectedProviderMapping,
        characters: input.voices.characters.map((voice) => voice.selectedProviderMapping),
      });
      if (failure) throw failure;
      return {
        uri: "asset:///fake.wav",
        bytes: 1,
        format: "wav",
        durationSec: 1,
        timing: { durationSec: 1, alignment: "none" },
        provider,
        model: `${provider}-v1`,
        voiceIdentity: "voice-1",
        generationSource: provider,
        generationModel: `${provider}-v1`,
      };
    },
  });

  const fallback = withAudioFallback(
    makeProvider("primary", new AudioProviderError("busy", "timeout")),
    makeProvider("fallback"),
  );
  const result = await fallback.generate(request("/tmp"));
  assert.equal(result.provider, "fallback");
  assert.equal(result.generationSource, "fallback");
  assert.equal(
    (result.provenance?.routing as { route?: string })?.route,
    "fallback",
  );
  assert.equal(
    (result.provenance?.routing as { primaryFailure?: { code?: string } })?.primaryFailure?.code,
    "timeout",
  );
  assert.deepEqual(seenMappings.at(-1), { narrator: undefined, characters: [undefined] });
  assert.notEqual(
    withAudioFallback(makeProvider("primary"), makeProvider("fallback", undefined, "fallback-a")).metadata.identity.configurationFingerprint,
    withAudioFallback(makeProvider("primary"), makeProvider("fallback", undefined, "fallback-b")).metadata.identity.configurationFingerprint,
  );

  const nonRetryable = withAudioFallback(
    makeProvider("primary", new AudioProviderError("bad voice", "invalid_request")),
    makeProvider("fallback"),
  );
  await assert.rejects(() => nonRetryable.generate(request("/tmp")), /bad voice/);
  assert.equal(shouldRetryAudioProviderError(new AudioProviderError("bad", "invalid_request")), false);
  assert.equal(shouldRetryAudioProviderError(new Error("unknown")), true);
});

test("audio cache identity includes provider configuration and meaningful plan inputs", () => {
  const base = {
    stageName: "audio_generation" as const,
    sceneId: scene.id,
    provider: "heuristic",
    model: "local-audio-wave-v1",
    generationConfigVersion: "audio-v5-phase12",
    sceneImageMode: "",
    promptVersion: null,
    fallbackVariant: null,
    continuityHash: null,
    characterReferenceFingerprint: null,
    sceneImageReferenceMode: null,
    providerRoute: null,
    motionPlanHash: null,
    audioPlanHash: "plan-a",
    subtitlePlanHash: null,
    upstreamActiveAssetHash: null,
  };
  assert.notEqual(
    buildSceneCacheKey(base),
    buildSceneCacheKey({ ...base, providerConfigurationFingerprint: "voice-config-b" }),
  );
  assert.notEqual(buildSceneCacheKey(base), buildSceneCacheKey({ ...base, audioPlanHash: "plan-b" }));
  const legacyInput = {
      stageName: "audio_generation",
      sceneId: scene.id,
      continuityHash: null,
      motionPlanHash: null,
      fallbackVariant: null,
      promptVersion: null,
      audioPlanHash: "legacy-plan",
      upstreamActiveAssetHash: null,
    } as const;
  assert.equal(
    buildLegacyAudioCacheKey(legacyInput),
    buildSceneCacheKey({
      stageName: "audio_generation",
      sceneId: scene.id,
      provider: "heuristic",
      model: "heuristic-audio-json-v1",
      generationConfigVersion: "audio-v5-phase12",
      sceneImageMode: "",
      promptVersion: null,
      fallbackVariant: null,
      continuityHash: null,
      characterReferenceFingerprint: null,
      sceneImageReferenceMode: null,
      providerRoute: null,
      motionPlanHash: null,
      audioPlanHash: "legacy-plan",
      subtitlePlanHash: null,
      upstreamActiveAssetHash: null,
    }),
  );
});