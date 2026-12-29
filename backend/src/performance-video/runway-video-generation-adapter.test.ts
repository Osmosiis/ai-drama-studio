import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { RunwayVideoGenerationAdapter } from "./runway-video-generation-adapter.js";
import type { VideoGenerationRequest } from "../providers/video-generation.js";

test("Runway adapter submits, polls, and downloads a completed text-to-video job", async () => {
  const outputRoot = await mkdtemp(join(tmpdir(), "runway-adapter-test-"));
  const calls: string[] = [];
  const provider = new RunwayVideoGenerationAdapter({
    apiKey: "test-secret",
    sleepImpl: async () => {},
    fetchImpl: async (input, init) => {
      const url = String(input);
      calls.push(url);
      if (url.endsWith("/v1/text_to_video")) {
        assert.equal(init?.method, "POST");
        return new Response(JSON.stringify({ id: "job-123", status: "PENDING" }), { status: 200 });
      }
      if (url.endsWith("/v1/tasks/job-123")) {
        return new Response(
          JSON.stringify({ id: "job-123", status: "SUCCEEDED", output: ["https://media.runway.test/video.mp4"] }),
          { status: 200 },
        );
      }
      if (url === "https://media.runway.test/video.mp4") {
        return new Response(new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112]), { status: 200 });
      }
      throw new Error(`Unexpected mocked URL: ${url}`);
    },
  });
  const request: VideoGenerationRequest = {
    projectId: "project-test",
    sceneId: "scene-test",
    prompt: "A vertical dramatic scene",
    targetDurationSec: 4,
    aspectRatio: "9:16",
    attempt: 1,
    variant: "primary",
    outputRoot,
  };

  try {
    const result = await provider.generate(request);
    assert.equal(result.provider, "runway");
    assert.equal(result.jobStatus, "succeeded");
    assert.equal(result.providerJobId, "job-123");
    assert.equal(calls.length, 3);
    assert.deepEqual(await readFile(result.absolutePath), Buffer.from([0, 0, 0, 24, 102, 116, 121, 112]));
  } finally {
    await rm(outputRoot, { recursive: true, force: true });
  }
});

