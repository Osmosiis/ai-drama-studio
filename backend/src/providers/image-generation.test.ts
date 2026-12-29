import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import assert from "node:assert/strict";
import type { Scene } from "@prisma/client";
import { buildSceneCacheKey } from "../lib/cache-key.js";
import { HeuristicImageGenerationAdapter } from "../media-generation/adapters/heuristic-image-generation-adapter.js";
import { OpenAiImageGenerationAdapter } from "../media-generation/adapters/openai-image-generation-adapter.js";
import {
  MediaFailureCode,
  MediaGenerationError,
} from "../media-generation/media-generation-errors.js";
import {
  nextSceneImageAssetVersion,
  sceneImageActiveAssetUpsert,
  sceneImageAttemptVariant,
  shouldGenerateSceneImage,
} from "../media-generation/run-media-generation.js";
import { generateSceneVisual } from "../media-generation/provider-media-generation.js";
import { resolveImageGenerationProvider } from "./image-generation-registry.js";
import {
  IMAGE_GENERATION_CAPABILITY,
  ImageProviderError,
  normalizeImageProviderError,
  type ImageGenerationProvider,
} from "./image-generation.js";

const scene = {
  id: "00000000-0000-0000-0000-000000000001",
  motionPlan: { shotType: "close_up", cameraMove: "push_in", emotionTag: "tense" },
} as unknown as Scene;

test("heuristic adapter preserves the current vertical SVG output", async () => {
  const outputRoot = await mkdtemp(join(tmpdir(), "ai-drama-image-"));
  const adapter = new HeuristicImageGenerationAdapter();
  const result = await adapter.generate({
    projectId: "00000000-0000-0000-0000-000000000002",
    scene,
    prompt: "A tense reveal",
    variant: "primary",
    attempt: 1,
    outputRoot,
  });

  assert.equal(adapter.metadata.identity.capability, "image_generation");
  assert.equal(result.provider, "heuristic");
  assert.equal(result.model, "heuristic-svg-v1");
  assert.equal(result.format, "svg");
  assert.equal(result.width, 1080);
  assert.equal(result.height, 1920);
  assert.match(result.uri, /scene-stills\/.*\.svg$/);
  assert.equal(result.compatibilityMetadata?.sceneImageReferenceMode, null);
  assert.match(await readFile(join(outputRoot, "00000000-0000-0000-0000-000000000002", "scene-stills", `${scene.id}-a1-primary.svg`), "utf8"), /AI Drama Scene Still/);
});

test("configured image registry resolves the compatibility heuristic provider", () => {
  const resolution = resolveImageGenerationProvider();
  assert.equal(resolution.identity.capability, "image_generation");
  assert.equal(resolution.identity.provider, "heuristic");
  assert.equal(resolution.identity.model, "heuristic-svg-v1");
  resolution.provider.validateConfiguration();
});

test("registry reports missing strict configuration without constructing a provider", () => {
  assert.throws(
    () =>
      resolveImageGenerationProvider(0, {
        configuredProvider: "auto",
        imageMode: "strict",
        nodeEnv: "production",
        openAiApiKey: "",
      }),
    /OPENAI_API_KEY is required/,
  );
});

test("registry fallback is injectable and only handles retryable provider failures", async () => {
  let fallbackCalls = 0;
  const fallback: ImageGenerationProvider = {
    metadata: {
      identity: { capability: IMAGE_GENERATION_CAPABILITY, provider: "heuristic", model: "test-svg" },
      supports: { conditionedReferences: false, asynchronousJobs: false, costMetadata: false },
    },
    validateConfiguration() {},
    async generate() {
      fallbackCalls += 1;
      return {
        uri: "asset:///fallback.svg",
        width: 1080,
        height: 1920,
        format: "svg",
        bytes: 1,
        provider: "heuristic",
        model: "test-svg",
        validationPolicy: "standard",
        generationSource: "heuristic",
        generationModel: "local-svg",
      };
    },
  };
  const primary: ImageGenerationProvider = {
    ...fallback,
    metadata: {
      ...fallback.metadata,
      identity: { ...fallback.metadata.identity, provider: "openai", model: "test-model" },
    },
    async generate() {
      throw new ImageProviderError("temporary", "provider_unavailable");
    },
  };
  const resolved = resolveImageGenerationProvider(0, {
    configuredProvider: "openai",
    imageMode: "fallback",
    nodeEnv: "test",
    openAiApiKey: "test",
    openAiFactory: () => primary,
    heuristicFactory: () => fallback,
    routeResolver: () => ({ route: "generations", effectiveModel: "test-model" }),
  });
  const result = await resolved.provider.generate({} as never);
  assert.equal(result.provider, "heuristic");
  assert.equal(fallbackCalls, 1);
});

test("normalized provider failures retain category and retryability", () => {
  assert.equal(normalizeImageProviderError(new Error("openai 429 rate limit"), "openai").code, "rate_limit");
  assert.equal(normalizeImageProviderError(new Error("openai 401 unauthorized"), "openai").retryable, false);
  assert.equal(normalizeImageProviderError(new Error("openai 400 invalid input"), "openai").code, "invalid_request");
  assert.equal(normalizeImageProviderError(new Error("openai 422 invalid input"), "openai").retryable, false);
  assert.equal(normalizeImageProviderError(new Error("gateway 503"), "openai").code, "provider_unavailable");
  assert.equal(new ImageProviderError("invalid", "invalid_request").retryable, false);
  assert.equal(new ImageProviderError("timeout", "timeout").retryable, true);
});

test("OpenAI adapter exposes generic metadata and normalizes configuration errors", () => {
  const adapter = new OpenAiImageGenerationAdapter({
    route: "generations",
    effectiveModel: "test-model",
  }, { apiKey: () => "" });
  assert.equal(adapter.metadata.identity.capability, "image_generation");
  assert.equal(adapter.metadata.identity.provider, "openai");
  assert.equal(adapter.metadata.identity.model, "test-model");
  assert.throws(
    () => adapter.validateConfiguration(),
    (error: unknown) =>
      error instanceof ImageProviderError &&
      error.code === "configuration_error" &&
      error.retryable === false,
  );
});

test("OpenAI adapter generation normalizes provider status and retryability", async () => {
  const adapter = new OpenAiImageGenerationAdapter(
    {
      route: "generations",
      effectiveModel: "test-model",
    },
    {
      apiKey: () => "test-key",
      generateImage: async () => {
        throw new MediaGenerationError(
          "openai_images_failed:429:rate limit",
          MediaFailureCode.PROVIDER_REQUEST,
        );
      },
    },
  );
  await assert.rejects(
    () =>
      adapter.generate({
        projectId: "project-1",
        scene,
        prompt: "A tense reveal",
        variant: "primary",
        attempt: 1,
        outputRoot: "/tmp",
      }),
    (error: unknown) =>
      error instanceof ImageProviderError &&
      error.code === "rate_limit" &&
      error.retryable === true,
  );
});

test("OpenAI adapter records reference mode only for conditioned generation", async () => {
  const generateImage = async (input: {
    effectiveModel?: string;
    route?: "generations" | "edits";
  }) => ({
    uri: "asset:///test.png",
    absolutePath: "/tmp/test.png",
    width: 1024,
    height: 1792,
    format: "png" as const,
    bytes: 10,
    generationSource: "openai" as const,
    generationModel: input.effectiveModel ?? "test-model",
    imageApiRoute: input.route ?? "generations",
  });
  const text = new OpenAiImageGenerationAdapter(
    { route: "generations", effectiveModel: "test-model" },
    { apiKey: () => "test-key", generateImage },
  );
  const conditioned = new OpenAiImageGenerationAdapter(
    { route: "edits", effectiveModel: "test-model" },
    { apiKey: () => "test-key", generateImage },
  );
  const request = {
    projectId: "project-1",
    scene,
    prompt: "A tense reveal",
    variant: "primary" as const,
    attempt: 1,
    outputRoot: "/tmp",
    referenceImageAbsolutePaths: ["/tmp/reference.png"],
  };
  const textResult = await text.generate(request);
  const conditionedResult = await conditioned.generate(request);
  assert.equal(textResult.compatibilityMetadata?.sceneImageReferenceMode, null);
  assert.equal(conditionedResult.compatibilityMetadata?.sceneImageReferenceMode, "text");
  assert.equal(conditionedResult.compatibilityMetadata?.referenceImageCountForApi, 1);
});

test("cache identity changes when provider or model changes", () => {
  const base = {
    stageName: "media_generation" as const,
    sceneId: scene.id,
    provider: "heuristic",
    model: "heuristic-svg-v1",
    providerConfigurationFingerprint: undefined,
    generationConfigVersion: "test",
    sceneImageMode: "strict",
    promptVersion: 1,
    fallbackVariant: null,
    continuityHash: "continuity",
    characterReferenceFingerprint: "refs",
    sceneImageReferenceMode: null,
    providerRoute: null,
    motionPlanHash: "motion",
    audioPlanHash: null,
    subtitlePlanHash: null,
    upstreamActiveAssetHash: null,
  };
  assert.notEqual(
    buildSceneCacheKey(base),
    buildSceneCacheKey({ ...base, provider: "openai", model: "test-model" }),
  );
  assert.notEqual(
    buildSceneCacheKey(base),
    buildSceneCacheKey({ ...base, providerConfigurationFingerprint: "different-settings" }),
  );
  assert.equal(buildSceneCacheKey(base), buildSceneCacheKey({ ...base }));
});

test("compatibility facade still generates the illustrated heuristic path", async () => {
  const outputRoot = await mkdtemp(join(tmpdir(), "ai-drama-image-facade-"));
  const result = await generateSceneVisual({
    projectId: "00000000-0000-0000-0000-000000000003",
    scene,
    prompt: "A preserved illustrated scene",
    variant: "primary",
    attempt: 1,
    outputRoot,
  });
  assert.equal(result.generationSource, "heuristic");
  assert.equal(result.provider, "heuristic");
  assert.equal(result.model, "heuristic-svg-v1");
  assert.equal(result.validationPolicy, "standard");
});

test("asset versioning keeps the existing monotonic behavior", () => {
  assert.equal(nextSceneImageAssetVersion(null), 1);
  assert.equal(nextSceneImageAssetVersion(undefined), 1);
  assert.equal(nextSceneImageAssetVersion(4), 5);
});

test("SceneActiveAsset upsert keeps one scene_still pointer and replaces only its asset id", () => {
  assert.deepEqual(
    sceneImageActiveAssetUpsert("scene-1", "asset-2"),
    {
      where: {
        sceneId_assetType: {
          sceneId: "scene-1",
          assetType: "scene_still",
        },
      },
      create: {
        sceneId: "scene-1",
        assetType: "scene_still",
        assetId: "asset-2",
      },
      update: { assetId: "asset-2" },
    },
  );
});

test("selective repair continues to target failed scenes only", () => {
  assert.equal(shouldGenerateSceneImage("failed", true), true);
  assert.equal(shouldGenerateSceneImage("completed", true), false);
  assert.equal(shouldGenerateSceneImage("planned", true), false);
  assert.equal(shouldGenerateSceneImage("completed", false), true);
});

test("retry behavior keeps the first primary attempt and later fallback attempts", () => {
  assert.equal(sceneImageAttemptVariant(1), "primary");
  assert.equal(sceneImageAttemptVariant(2), "fallback");
  assert.equal(sceneImageAttemptVariant(3), "fallback");
});

test("non-retryable provider errors do not invoke the configured fallback", async () => {
  let fallbackCalls = 0;
  const fallback: ImageGenerationProvider = {
    metadata: {
      identity: { capability: IMAGE_GENERATION_CAPABILITY, provider: "fallback", model: "test" },
      supports: { conditionedReferences: false, asynchronousJobs: false, costMetadata: false },
    },
    validateConfiguration() {},
    async generate() {
      fallbackCalls += 1;
      throw new Error("fallback should not run");
    },
  };
  const primary: ImageGenerationProvider = {
    ...fallback,
    metadata: {
      ...fallback.metadata,
      identity: { ...fallback.metadata.identity, provider: "primary" },
    },
    async generate() {
      throw new ImageProviderError("bad request", "invalid_request", { retryable: false });
    },
  };
  const resolved = resolveImageGenerationProvider(0, {
    configuredProvider: "openai",
    imageMode: "fallback",
    nodeEnv: "test",
    openAiApiKey: "test",
    openAiFactory: () => primary,
    heuristicFactory: () => fallback,
    routeResolver: () => ({ route: "generations", effectiveModel: "test-model" }),
  });
  await assert.rejects(
    () => resolved.provider.generate({} as never),
    (error: unknown) =>
      error instanceof ImageProviderError &&
      error.code === "invalid_request" &&
      error.retryable === false,
  );
  assert.equal(fallbackCalls, 0);
});
