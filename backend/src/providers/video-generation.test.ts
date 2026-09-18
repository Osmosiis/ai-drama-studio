import assert from "node:assert/strict";
import test from "node:test";
import {
  VIDEO_GENERATION_CAPABILITY,
  VideoProviderError,
  type VideoGenerationProvider,
  type VideoGenerationRequest,
  type VideoGenerationResult,
} from "./video-generation.js";
import { withVideoGenerationFallback } from "./video-generation-registry.js";

const request: VideoGenerationRequest = {
  projectId: "project",
  sceneId: "scene",
  prompt: "A careful camera move",
  targetDurationSec: 8,
  aspectRatio: "9:16",
  profile: "performance-shot-v1",
  motionPlan: { camera: "track" },
  attempt: 1,
  variant: "primary",
  outputRoot: "/tmp",
};

function fake(provider: string, failure?: VideoProviderError): VideoGenerationProvider {
  return {
    metadata: {
      identity: { capability: VIDEO_GENERATION_CAPABILITY, provider, model: `${provider}-model` },
      supports: {
        textToVideo: true,
        imageToVideo: true,
        referenceImages: true,
        audioGeneration: false,
        seed: true,
        motionControls: true,
        asynchronousJobs: true,
        polling: true,
        webhooks: true,
      },
    },
    validateConfiguration() {},
    async generate(input): Promise<VideoGenerationResult> {
      if (failure) throw failure;
      return {
        uri: `asset:///${input.sceneId}.mp4`,
        absolutePath: `/tmp/${input.sceneId}.mp4`,
        bytes: 1,
        format: "mp4",
        provider,
        model: `${provider}-model`,
        jobStatus: "succeeded",
        providerJobId: `${provider}-job`,
        warnings: [],
        provenance: { capability: VIDEO_GENERATION_CAPABILITY },
      };
    },
  };
}

test("generic video request and async result remain vendor-neutral", async () => {
  const provider = fake("deterministic");
  const result = await provider.generate(request);
  assert.equal(result.jobStatus, "succeeded");
  assert.equal(result.providerJobId, "deterministic-job");
  assert.equal(provider.metadata.supports.webhooks, true);
  assert.equal(provider.metadata.supports.referenceImages, true);
});

test("video fallback is retryable-only and attributes the fallback producer", async () => {
  const fallback = withVideoGenerationFallback(
    fake("primary", new VideoProviderError("busy", "timeout")),
    fake("fallback"),
  );
  const result = await fallback.generate(request);
  assert.equal(result.provider, "fallback");
  assert.equal((result.provenance.routing as { route: string }).route, "fallback");

  const blocked = withVideoGenerationFallback(
    fake("primary", new VideoProviderError("bad request", "invalid_request")),
    fake("fallback"),
  );
  await assert.rejects(() => blocked.generate(request), /bad request/);
});