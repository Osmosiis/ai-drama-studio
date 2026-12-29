import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";

/** Offline: the Daniel/Zara fixture through the real routes, with only the provider HTTP APIs faked. */
test("one-scene handoff, attempt limit, approval and job resume", { timeout: 280_000 }, async (t) => {
  const work = mkdtempSync(join(tmpdir(), "one-scene-"));
  const ffmpeg = (...args: string[]) => execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", ...args]);
  const still = (name: string, source: string) => {
    ffmpeg("-f", "lavfi", "-i", source, "-frames:v", "1", join(work, name));
    return readFileSync(join(work, name));
  };
  const daniel = still("daniel.png", "color=c=blue:size=720x1280");
  const zara = still("zara.png", "color=c=green:size=720x1280");
  const generated = still("generated.png", "testsrc2=size=1024x1536");
  ffmpeg("-f", "lavfi", "-i", "testsrc2=size=720x1280:rate=24:duration=5", "-pix_fmt", "yuv420p", join(work, "clip.mp4"));
  ffmpeg("-f", "lavfi", "-i", "sine=frequency=330:duration=4", join(work, "voice.mp3"));
  const clip = readFileSync(join(work, "clip.mp4"));
  const voice = readFileSync(join(work, "voice.mp3"));

  Object.assign(process.env, {
    ASSET_ROOT: join(work, "assets"),
    PIPELINE_MAX_SCENE_RETRIES: "1",
    OPENAI_API_KEY: "fake-openai",
    ANTHROPIC_API_KEY: "fake-anthropic",
    RUNWAY_API_KEY: "fake-runway",
    ELEVENLABS_API_KEY: "fake-elevenlabs",
    ELEVENLABS_VOICE_ID: "fake-voice",
  });

  // Each counter is one billable request. "fail" queues make the next request misbehave.
  const sent = { claude: 0, image: 0, video: 0, speech: 0 };
  const fail = { image: [] as string[], video: [] as string[], poll: [] as string[], speech: [] as string[] };
  let imageForm: FormData | undefined;
  let videoBody: Record<string, unknown> | undefined;
  const misbehave = (mode: string | undefined) => {
    if (mode === "network") throw new TypeError("fetch failed: socket timeout");
    if (mode === "rejected") return new Response('{"error":{"message":"bad input"}}', { status: 400 });
    return undefined;
  };
  const originalFetch = globalThis.fetch;
  const originalSetTimeout = globalThis.setTimeout;
  globalThis.setTimeout = ((fn: () => void, ms?: number) =>
    originalSetTimeout(fn, ms === 5000 ? 0 : ms)) as typeof setTimeout;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    if (url === "https://api.anthropic.com/v1/messages") {
      sent.claude++;
      const request = JSON.parse(JSON.parse(String(init?.body)).messages[0].content);
      const scenes = request.scenes.map((s: { sceneId: string }) => ({
        sceneId: s.sceneId,
        prompt: "Daniel reaches across the kitchen table and Zara takes his hand.",
        fallbackPrompt: "Daniel and Zara holding hands.",
        shotType: "medium",
        cameraMove: "slow_push_in",
        transitionHint: "cut",
        emotionTag: "tense",
        fallbackVariant: "static",
      }));
      return new Response(
        JSON.stringify({ stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify({ scenes }) }] }),
      );
    }
    if (url === "https://api.openai.com/v1/images/edits") {
      sent.image++;
      imageForm = init!.body as FormData;
      return misbehave(fail.image.shift()) ?? new Response(JSON.stringify({ data: [{ b64_json: generated.toString("base64") }] }));
    }
    if (url === "https://api.dev.runwayml.com/v1/image_to_video") {
      sent.video++;
      videoBody = JSON.parse(String(init?.body));
      return misbehave(fail.video.shift()) ?? new Response(JSON.stringify({ id: `job-${sent.video}`, status: "PENDING" }));
    }
    if (url.startsWith("https://api.dev.runwayml.com/v1/tasks/")) {
      const bad = misbehave(fail.poll.shift());
      if (bad) return bad;
      const id = url.split("/").pop();
      return new Response(JSON.stringify({ id, status: "SUCCEEDED", output: ["https://media.invalid/clip.mp4"] }));
    }
    if (url === "https://media.invalid/clip.mp4") return new Response(clip);
    if (url.startsWith("https://api.elevenlabs.io/v1/text-to-speech/")) {
      sent.speech++;
      return misbehave(fail.speech.shift()) ?? new Response(voice);
    }
    throw new Error(`Unexpected network call: ${url}`);
  }) as typeof fetch;

  const { default: Fastify } = await import("fastify");
  const { registerProjectRoutes } = await import("./projects.js");
  const { prisma } = await import("../lib/prisma.js");
  const { createOneSceneFixture, ONE_SCENE_NARRATION } = await import("../fixtures/one-scene.js");
  const app = Fastify();
  await registerProjectRoutes(app);
  const created: string[] = [];

  const inject = async (method: "GET" | "POST" | "PATCH", url: string, payload?: object) => {
    const res = await app.inject({ method, url, ...(payload ? { payload } : {}) });
    return { status: res.statusCode, body: res.json() };
  };
  const fixture = async (portraits: Buffer[] = [daniel, zara]) => {
    const made = await createOneSceneFixture();
    created.push(made.projectId);
    const characters = await prisma.character.findMany({ where: { projectId: made.projectId } });
    for (const [i, name] of ["Daniel", "Zara"].entries()) {
      if (!portraits[i]) continue;
      const character = characters.find((c) => c.name === name)!;
      const res = await inject("POST", `/projects/${made.projectId}/characters/${character.id}/references`, {
        fileName: `${name}.png`,
        mimeType: "image/png",
        dataBase64: portraits[i]!.toString("base64"),
      });
      assert.ok(res.status < 300, JSON.stringify(res.body));
    }
    return made;
  };
  const advance = (projectId: string) => inject("POST", `/projects/${projectId}/pipeline/advance`);
  const stage = async (projectId: string) =>
    (await prisma.pipelineRun.findFirstOrThrow({ where: { projectId } })).currentStage;
  const ok = async (projectId: string) => {
    const res = await advance(projectId);
    assert.ok(res.status < 300, `${await stage(projectId)}: ${JSON.stringify(res.body)}`);
    return res.body;
  };
  const finish = async (projectId: string) => {
    for (let i = 0; i < 10; i++) {
      if ((await ok(projectId)).run?.status === "completed") return;
    }
    assert.fail("pipeline did not complete");
  };
  const approve = async (projectId: string, capability: string) => {
    const { body } = await inject("GET", `/projects/${projectId}/paid-attempts`);
    const item = body.items.find((i: { capability: string }) => i.capability === capability);
    assert.equal(item.needsApproval, true, `${capability} should be waiting for approval`);
    const res = await inject("POST", `/projects/${projectId}/paid-attempts/approve`, {
      scopeId: item.scopeId,
      capability,
    });
    assert.equal(res.status, 200);
  };
  const delta = () => {
    const before = { ...sent };
    return () => ({
      claude: sent.claude - before.claude,
      image: sent.image - before.image,
      video: sent.video - before.video,
      speech: sent.speech - before.speech,
    });
  };
  const none = { claude: 0, image: 0, video: 0, speech: 0 };

  try {
    await t.test("references go to the image provider and the scene image goes to Runway", async () => {
      const used = delta();
      const { projectId, sceneId } = await fixture();
      await finish(projectId);
      assert.deepEqual(used(), { claude: 1, image: 1, video: 1, speech: 1 });

      const references = imageForm!.getAll("image[]") as File[];
      assert.equal(imageForm!.get("model"), "gpt-image-2.6-sunburst");
      assert.equal(imageForm!.get("quality"), "medium");
      const bytes = await Promise.all(references.map(async (f) => Buffer.from(await f.arrayBuffer())));
      assert.equal(bytes.length, 2);
      assert.ok(bytes.some((b) => b.equals(daniel)) && bytes.some((b) => b.equals(zara)));

      const assets = await prisma.asset.findMany({ where: { projectId, ownerId: sceneId, status: "ready" } });
      const image = assets.find((a) => a.assetType === "scene_still")!;
      const video = assets.find((a) => a.assetType === "scene_performance_video")!;
      const frame = readFileSync(resolve(work, "assets", `${image.uri.slice("asset:///".length)}.start-720x1280.jpg`));
      assert.equal(videoBody!.promptImage, `data:image/jpeg;base64,${frame.toString("base64")}`);
      assert.equal(videoBody!.duration, 5);
      const provenance = (video.metadata as any).startingImage;
      assert.equal(provenance.assetId, image.id);
      assert.equal(provenance.provider, "openai");
      assert.equal(provenance.characterReferenceAssetIds.length, 2);
      assert.equal((image.metadata as any).providerIdentity, "openai");

      const final = await prisma.asset.findFirstOrThrow({ where: { projectId, assetType: "final_mp4", status: "ready" } });
      ffmpeg("-v", "error", "-i", resolve(work, "assets", final.uri.slice("asset:///".length)), "-f", "null", "-");
      const subtitle = await prisma.asset.findFirstOrThrow({ where: { projectId, assetType: "subtitle_track" } });
      assert.match(readFileSync(resolve(work, "assets", subtitle.uri.slice("asset:///".length)), "utf8"), /Daniel/);
      assert.ok(ONE_SCENE_NARRATION.includes("Daniel"));
    });

    await t.test("a missing image provider or reference fails before any paid request", async () => {
      const used = delta();
      const unsupported = await fixture();
      await prisma.project.update({
        where: { id: unsupported.projectId },
        data: {
          providerSelections: {
            planning: "anthropic",
            scenePlanning: "anthropic",
            image: "heuristic",
            video: "runway",
            narration: "elevenlabs",
          },
        },
      });
      await prisma.pipelineRun.deleteMany({ where: { projectId: unsupported.projectId } });
      const start = await inject("POST", `/projects/${unsupported.projectId}/pipeline/start`);
      assert.equal(start.status, 400);
      assert.match(start.body.error, /accepts character references/);

      const missing = await fixture([daniel]);
      await ok(missing.projectId); // scene planning
      const res = await advance(missing.projectId);
      assert.equal(res.status, 400);
      assert.match(res.body.error, /Missing: Zara/);
      assert.deepEqual(used(), { ...none, claude: 1 });
    });

    await t.test("a job whose polling timed out is collected, not resubmitted", async () => {
      const used = delta();
      const { projectId } = await fixture();
      await ok(projectId);
      fail.poll.push("network");
      assert.equal((await advance(projectId)).status, 400);
      let row = await prisma.paidAttempt.findFirstOrThrow({ where: { projectId, capability: "video" } });
      assert.equal(row.status, "submitted");
      assert.ok(row.providerJobId);
      await ok(projectId); // resumed run
      assert.deepEqual(used(), { claude: 1, image: 1, video: 1, speech: 0 });
      row = await prisma.paidAttempt.findFirstOrThrow({ where: { projectId, capability: "video" } });
      assert.equal(row.status, "succeeded");
      assert.equal(await prisma.paidAttempt.count({ where: { projectId, capability: "video" } }), 1);
    });

    for (const [capability, provider, mode] of [
      ["video", "video", "network"],
      ["video", "video", "rejected"],
      ["image", "image", "network"],
      ["narration", "speech", "network"],
    ] as const) {
      await t.test(`${capability} ${mode} failure needs approval before it is sent again`, async () => {
        const { projectId } = await fixture();
        await ok(projectId); // scene planning
        if (capability === "narration") await ok(projectId); // performance video
        if (capability === "narration") await ok(projectId); // media stage (skipped)
        const used = delta();
        fail[provider].push(mode);
        assert.equal((await advance(projectId)).status, 400);
        assert.equal(used()[provider], 1);

        // Resuming, manual repair and a brand-new run must not send it again.
        const again = delta();
        assert.equal((await advance(projectId)).status, 400);
        await inject("POST", `/projects/${projectId}/pipeline/repair`);
        assert.equal(again()[provider], 0);

        await approve(projectId, capability);
        const approved = delta();
        await finish(projectId);
        assert.equal(approved()[provider], 1);
        const rows = await prisma.paidAttempt.findMany({ where: { projectId, capability } });
        assert.equal(rows.length, 2);
      });
    }

    await t.test("validation repair and a restarted pipeline do not buy media again", async () => {
      const { projectId, sceneId } = await fixture();
      for (let i = 0; i < 6; i++) await ok(projectId); // up to validation
      assert.equal(await stage(projectId), "validation");
      // Lose the narration output so that validation asks for it to be regenerated.
      await prisma.sceneActiveAsset.deleteMany({ where: { sceneId, assetType: "audio_mix" } });
      await prisma.asset.deleteMany({ where: { projectId, assetType: "audio_mix" } });
      const used = delta();
      assert.equal((await advance(projectId)).status, 400);
      await inject("POST", `/projects/${projectId}/pipeline/repair`);
      assert.deepEqual(used(), none);

      // A new run starts at planning, which has its own limit of one request per project.
      await prisma.paidAttempt.create({
        data: {
          projectId,
          scopeId: projectId,
          capability: "planning",
          attempt: 1,
          status: "succeeded",
          provider: "anthropic",
          model: "claude",
        },
      });
      await prisma.pipelineRun.updateMany({ where: { projectId }, data: { status: "cancelled" } });
      await inject("POST", `/projects/${projectId}/pipeline/start`);
      const res = await advance(projectId);
      assert.equal(res.status, 400);
      assert.match(res.body.error, /limit reached/);
      assert.deepEqual(used(), none);
    });
  } finally {
    globalThis.fetch = originalFetch;
    globalThis.setTimeout = originalSetTimeout;
    await app.close();
    await prisma.project.deleteMany({ where: { id: { in: created } } });
    await prisma.$disconnect();
    rmSync(work, { recursive: true, force: true });
  }
});
