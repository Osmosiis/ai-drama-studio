import assert from "node:assert/strict";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import test from "node:test";
import {
  isCompletedVideoResult,
  normalizeVideoJobStatus,
  normalizeVideoProviderError,
  shouldRetryVideoProviderError,
  validateVideoRequestCapabilities,
  VIDEO_GENERATION_CAPABILITY,
  VideoProviderError,
  type VideoGenerationOutcome,
  type VideoGenerationProvider,
  type VideoGenerationRequest,
} from "./video-generation.js";
import {
  buildVideoRouteFingerprint,
  registerVideoGenerationProvider,
  resolveVideoGenerationProvider,
  videoProviderConfiguredForStrictRun,
  withVideoGenerationFallback,
} from "./video-generation-registry.js";
import { OpenAiVideoGenerationAdapter } from "../performance-video/openai-video-generation-adapter.js";

const baseRequest: VideoGenerationRequest = {
  projectId: "proj-test",
  sceneId: "scene-test",
  prompt: "A careful camera move",
  targetDurationSec: 8,
  aspectRatio: "9:16",
  profile: "performance-shot-v1",
  motionPlan: { camera: "track" },
  attempt: 1,
  variant: "primary",
  outputRoot: tmpdir(),
};

function makeFakeProvider(
  provider: string,
  options: {
    failure?: VideoProviderError;
    pending?: boolean;
    supports?: Partial<VideoGenerationProvider["metadata"]["supports"]>;
    onGenerate?: (req: VideoGenerationRequest) => void;
  } = {},
): VideoGenerationProvider {
  return {
    metadata: {
      identity: {
        capability: VIDEO_GENERATION_CAPABILITY,
        provider,
        model: `${provider}-model`,
        configurationFingerprint: `${provider}-cfg`,
      },
      supports: {
        textToVideo: true,
        imageToVideo: true,
        referenceImages: true,
        aspectRatios: ["9:16", "16:9"],
        durationRangeSec: { min: 4, max: 12 },
        resolutions: [{ width: 1080, height: 1920 }],
        audioGeneration: false,
        seed: true,
        motionControls: true,
        asynchronousJobs: true,
        polling: true,
        webhooks: true,
        ...options.supports,
      },
    },
    validateConfiguration() {},
    async generate(input): Promise<VideoGenerationOutcome> {
      options.onGenerate?.(input);
      if (options.failure) throw options.failure;
      if (options.pending) {
        return {
          jobStatus: "processing",
          provider,
          model: `${provider}-model`,
          configurationFingerprint: `${provider}-cfg`,
          providerJobId: `${provider}-pending-job`,
          progress: 0.4,
          warnings: [],
          provenance: { capability: VIDEO_GENERATION_CAPABILITY },
        };
      }
      return {
        jobStatus: "succeeded",
        uri: `asset:///${input.sceneId}.mp4`,
        absolutePath: `/tmp/${input.sceneId}.mp4`,
        bytes: 128,
        format: "mp4",
        provider,
        model: `${provider}-model`,
        configurationFingerprint: `${provider}-cfg`,
        providerJobId: `${provider}-job`,
        warnings: [],
        provenance: { capability: VIDEO_GENERATION_CAPABILITY, actualProducer: provider },
      };
    },
  };
}

test("generic video request supports discriminated completed and pending async outcomes", async () => {
  const completedProvider = makeFakeProvider("deterministic");
  const completed = await completedProvider.generate(baseRequest);
  assert.equal(isCompletedVideoResult(completed), true);
  if (isCompletedVideoResult(completed)) {
    assert.equal(completed.jobStatus, "succeeded");
    assert.equal(completed.providerJobId, "deterministic-job");
    assert.equal(completed.format, "mp4");
  }

  const pendingProvider = makeFakeProvider("async-vendor", { pending: true });
  const pending = await pendingProvider.generate(baseRequest);
  assert.equal(isCompletedVideoResult(pending), false);
  assert.equal(pending.jobStatus, "processing");
  assert.equal(pending.providerJobId, "async-vendor-pending-job");
  assert.equal("uri" in pending, false);
});

test("request-aware capability validation enforces aspect ratio, duration, image/reference, and strips optional references", () => {
  const textOnly = makeFakeProvider("text-only", {
    supports: {
      imageToVideo: false,
      referenceImages: false,
      aspectRatios: ["9:16"],
      durationRangeSec: { min: 4, max: 10 },
      seed: false,
    },
  });

  const optionalRefs = validateVideoRequestCapabilities(textOnly, {
    ...baseRequest,
    referenceImageAssets: [{ uri: "asset:///portrait.png", identity: "p1:v1" }],
  });
  assert.equal(optionalRefs.request.referenceImageAssets, undefined);
  assert.equal(optionalRefs.warnings.length, 1);

  assert.throws(
    () =>
      validateVideoRequestCapabilities(textOnly, {
        ...baseRequest,
        referenceImageAssets: [{ uri: "asset:///portrait.png" }],
        requireReferenceImages: true,
      }),
    (err: unknown) => err instanceof VideoProviderError && err.code === "unsupported_capability" && !err.retryable,
  );

  assert.throws(
    () =>
      validateVideoRequestCapabilities(textOnly, {
        ...baseRequest,
        sourceImageAssets: [{ uri: "asset:///frame.png" }],
        requireImageToVideo: true,
      }),
    (err: unknown) => err instanceof VideoProviderError && err.code === "unsupported_capability",
  );

  assert.throws(
    () => validateVideoRequestCapabilities(textOnly, { ...baseRequest, aspectRatio: "16:9" }),
    (err: unknown) => err instanceof VideoProviderError && err.code === "unsupported_aspect_ratio",
  );

  assert.throws(
    () => validateVideoRequestCapabilities(textOnly, { ...baseRequest, targetDurationSec: 30 }),
    (err: unknown) => err instanceof VideoProviderError && err.code === "unsupported_duration",
  );

  assert.throws(
    () => validateVideoRequestCapabilities(textOnly, { ...baseRequest, seed: 42 }),
    (err: unknown) => err instanceof VideoProviderError && err.code === "unsupported_capability",
  );
});

test("registry supports registered non-OpenAI providers, overrides, off/stub compatibility, and generic strict checks", async () => {
  const unregister = registerVideoGenerationProvider("custom-video", () =>
    makeFakeProvider("custom-video"),
  );
  try {
    const resolved = resolveVideoGenerationProvider({ configuredProvider: "custom-video" });
    assert.equal(resolved.identity.provider, "custom-video");
    assert.equal(resolved.legacyVideoCache, undefined);
    assert.equal(videoProviderConfiguredForStrictRun(resolved), true);

    const sceneOverride = resolveVideoGenerationProvider({
      configuredProvider: "stub",
      projectProviderOverride: "off",
      sceneProviderOverride: "custom-video",
    });
    assert.equal(sceneOverride.identity.provider, "custom-video");
  } finally {
    unregister();
  }

  const offRes = resolveVideoGenerationProvider({ configuredProvider: "off" });
  assert.equal(videoProviderConfiguredForStrictRun(offRes), false);
  await assert.rejects(
    () => offRes.provider.generate(baseRequest),
    (err: unknown) =>
      err instanceof VideoProviderError &&
      err.code === "configuration_error" &&
      err.providerCode === "PROVIDER_OFF" &&
      !err.retryable,
  );

  const stubRes = resolveVideoGenerationProvider({ configuredProvider: "stub" });
  assert.equal(videoProviderConfiguredForStrictRun(stubRes), false);
  await assert.rejects(
    () => stubRes.provider.generate(baseRequest),
    (err: unknown) =>
      err instanceof VideoProviderError &&
      err.code === "non_retryable_generation_failure" &&
      err.providerCode === "PROVIDER_STUB" &&
      !err.retryable,
  );

  const unknownRes = resolveVideoGenerationProvider({ configuredProvider: "nonexistent" });
  assert.equal(videoProviderConfiguredForStrictRun(unknownRes), false);
  await assert.rejects(
    () => unknownRes.provider.generate(baseRequest),
    (err: unknown) =>
      err instanceof VideoProviderError &&
      err.code === "configuration_error" &&
      !err.retryable,
  );
});

test("OpenAI video adapter preserves request body, polls async jobs, normalizes statuses and errors", async () => {
  const outputRoot = resolve(tmpdir(), `openai-video-adapter-test-${Date.now()}`);
  const capturedBodies: Array<Record<string, unknown>> = [];
  let pollCalls = 0;

  const adapter = new OpenAiVideoGenerationAdapter({
    apiKey: "test-key",
    model: "sora-2",
    apiUrl: "https://mock.openai.test/v1/videos/generations",
    pollIntervalMs: 1,
    timeoutMs: 5000,
    sleepImpl: async () => {},
    fetchImpl: async (input, init) => {
      const url = String(input);
      if (url.endsWith("/v1/videos/generations")) {
        capturedBodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
        return new Response(JSON.stringify({ id: "job-123", status: "queued" }), { status: 200 });
      }
      if (url.endsWith("/v1/videos/job-123")) {
        pollCalls += 1;
        if (pollCalls === 1) {
          return new Response(JSON.stringify({ id: "job-123", status: "in_progress", progress: 0.5 }), {
            status: 200,
          });
        }
        return new Response(
          JSON.stringify({ id: "job-123", status: "completed", b64_json: Buffer.from("fake-mp4").toString("base64") }),
          { status: 200 },
        );
      }
      throw new Error(`Unexpected URL ${url}`);
    },
  });

  try {
    const out = await adapter.generate({
      ...baseRequest,
      outputRoot,
      referenceImageAssets: [{ uri: "asset:///ignored-optional-ref.png" }],
    });
    assert.equal(isCompletedVideoResult(out), true);
    if (isCompletedVideoResult(out)) {
      assert.equal(out.provider, "openai");
      assert.equal(out.model, "sora-2");
      assert.equal(out.providerJobId, "job-123");
      assert.equal(out.jobStatus, "succeeded");
      assert.equal(out.bytes, Buffer.byteLength("fake-mp4"));
      assert.equal(out.warnings.length, 1);
    }
    assert.deepEqual(capturedBodies[0], { model: "sora-2", prompt: baseRequest.prompt });

    const polled = await adapter.getJobStatus("job-123");
    assert.equal(polled.jobStatus, "succeeded");
    assert.equal(polled.providerJobId, "job-123");
  } finally {
    await rm(outputRoot, { recursive: true, force: true });
  }

  assert.equal(normalizeVideoJobStatus("queued"), "submitted");
  assert.equal(normalizeVideoJobStatus("in_progress"), "processing");
  assert.equal(normalizeVideoJobStatus("completed"), "succeeded");
  assert.equal(normalizeVideoJobStatus("canceled"), "cancelled");
  assert.equal(normalizeVideoJobStatus("error"), "failed");

  const authAdapter = new OpenAiVideoGenerationAdapter({
    apiKey: "bad-key",
    model: "sora-2",
    fetchImpl: async () => new Response("Unauthorized", { status: 401 }),
  });
  await assert.rejects(
    () => authAdapter.generate({ ...baseRequest, outputRoot }),
    (err: unknown) =>
      err instanceof VideoProviderError && err.code === "authentication_error" && !err.retryable,
  );

  const unsupportedAdapter = new OpenAiVideoGenerationAdapter({
    apiKey: "test-key",
    model: "sora-2",
    fetchImpl: async () => new Response("Not Found", { status: 404 }),
  });
  await assert.rejects(
    () => unsupportedAdapter.generate({ ...baseRequest, outputRoot }),
    (err: unknown) =>
      err instanceof VideoProviderError && err.code === "unsupported_capability" && !err.retryable,
  );

  const rateLimit = normalizeVideoProviderError(new Error("openai_video_failed:429:rate limit"), "openai");
  assert.equal(rateLimit.code, "rate_limit");
  assert.equal(rateLimit.retryable, true);
  assert.equal(shouldRetryVideoProviderError(rateLimit), true);

  const moderation = normalizeVideoProviderError(new Error("safety policy violation"), "openai");
  assert.equal(moderation.code, "moderation_rejection");
  assert.equal(moderation.retryable, false);
  assert.equal(shouldRetryVideoProviderError(moderation), false);

  const jobFailed = normalizeVideoProviderError(new Error("openai_video_job_failed:cancelled:{}"), "openai");
  assert.equal(jobFailed.code, "provider_job_failure");
  assert.equal(jobFailed.retryable, false);
});

test("video fallback is retryable-only, sets fallback variant, shares canonical route fingerprint, and supports deferred fallback", async () => {
  const seenFallbackVariants: string[] = [];
  const primary = makeFakeProvider("primary", {
    failure: new VideoProviderError("busy", "timeout", { provider: "primary" }),
  });
  const fallback = makeFakeProvider("fallback", {
    onGenerate: (req) => seenFallbackVariants.push(req.variant),
  });

  const expectedRouteFingerprint = buildVideoRouteFingerprint(
    primary.metadata.identity,
    fallback.metadata.identity,
  );

  const wrapped = withVideoGenerationFallback(primary, fallback);
  const result = await wrapped.generate(baseRequest);
  assert.equal(result.provider, "fallback");
  assert.deepEqual(seenFallbackVariants, ["fallback"]);
  const routing = result.provenance.routing as Record<string, unknown>;
  assert.equal(routing.route, "fallback");
  assert.equal(routing.variant, "fallback");
  assert.equal(routing.routeFingerprint, expectedRouteFingerprint);
  assert.equal(wrapped.metadata.identity.configurationFingerprint, expectedRouteFingerprint);

  const deferred = withVideoGenerationFallback(primary, fallback, {
    deferFallbackUntilFallbackVariant: true,
  });
  await assert.rejects(() => deferred.generate({ ...baseRequest, variant: "primary" }), /busy/);
  const secondAttempt = await deferred.generate({ ...baseRequest, attempt: 2, variant: "fallback" });
  assert.equal(secondAttempt.provider, "fallback");

  const blocked = withVideoGenerationFallback(
    makeFakeProvider("primary", {
      failure: new VideoProviderError("bad request", "invalid_request", { provider: "primary" }),
    }),
    fallback,
  );
  await assert.rejects(() => blocked.generate(baseRequest), /bad request/);
});
