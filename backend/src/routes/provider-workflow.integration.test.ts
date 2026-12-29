import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";

/**
 * Offline end-to-end run of Claude, OpenAI scene images, Runway and ElevenLabs through the real routes.
 * Only the four provider HTTP APIs are faked; media is real ffmpeg output.
 */
test("Claude planning, OpenAI scene images, Runway and ElevenLabs reach a final MP4", { timeout: 240_000 }, async () => {
  const work = mkdtempSync(join(tmpdir(), "provider-workflow-"));
  const ffmpeg = (...args: string[]) => execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", ...args]);
  ffmpeg("-f", "lavfi", "-i", "sine=frequency=330:duration=4", join(work, "voice.mp3"));
  ffmpeg("-f", "lavfi", "-i", "color=c=red:size=720x1280", "-frames:v", "1", join(work, "portrait.png"));
  // Like Runway, the fake returns a moving clip of exactly the requested length.
  const clip = (seconds: number) => {
    const path = join(work, `clip-${seconds}.mp4`);
    ffmpeg("-f", "lavfi", "-i", `testsrc2=size=720x1280:rate=24:duration=${seconds}`, "-pix_fmt", "yuv420p", path);
    return readFileSync(path);
  };
  const voice = readFileSync(join(work, "voice.mp3"));
  const portrait = readFileSync(join(work, "portrait.png"));

  Object.assign(process.env, {
    ASSET_ROOT: join(work, "assets"),
    OPENAI_API_KEY: "fake-openai",
    ANTHROPIC_API_KEY: "fake-anthropic",
    RUNWAY_API_KEY: "fake-runway",
    ELEVENLABS_API_KEY: "fake-elevenlabs",
    ELEVENLABS_VOICE_ID: "fake-voice",
  });

  ffmpeg("-f", "lavfi", "-i", "testsrc2=size=1024x1536", "-frames:v", "1", join(work, "scene.png"));
  const sceneImage = readFileSync(join(work, "scene.png")).toString("base64");
  let imageCalls = 0;
  const calls: string[] = [];
  const runwayBodies: Array<Record<string, unknown>> = [];
  const speechBodies: Array<Record<string, unknown>> = [];
  const claudeSchemas: string[] = [];
  const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
  const originalFetch = globalThis.fetch;
  const originalSetTimeout = globalThis.setTimeout;
  // Skip the adapter's 5 second poll interval.
  globalThis.setTimeout = ((fn: () => void, ms?: number) =>
    originalSetTimeout(fn, ms === 5000 ? 0 : ms)) as typeof setTimeout;

  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    calls.push(url);
    if (url === "https://api.openai.com/v1/images/edits") {
      imageCalls++;
      return json({ data: [{ b64_json: sceneImage }] });
    }
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, any>) : {};
    if (url === "https://api.anthropic.com/v1/messages") {
      const schema = body.output_config.format.schema;
      claudeSchemas.push(JSON.stringify(schema));
      const answer = fakeClaude(schema, JSON.parse(body.messages[0].content));
      return json({
        stop_reason: "end_turn",
        content: [
          { type: "thinking", thinking: "" },
          { type: "text", text: JSON.stringify(answer) },
        ],
        usage: { input_tokens: 10, output_tokens: 10 },
      });
    }
    if (url.startsWith("https://api.dev.runwayml.com/v1/")) {
      if (url.includes("/tasks/")) {
        return json({ id: url.split("/").pop(), status: "SUCCEEDED", output: [`https://media.invalid/${url.split("/").pop()}`] });
      }
      runwayBodies.push({ endpoint: url.split("/").pop(), ...body });
      return json({ id: `task-${runwayBodies.length}`, status: "PENDING", estimatedCost: { credits: 96 } });
    }
    if (url.startsWith("https://media.invalid/task-")) {
      const task = Number(url.split("task-")[1]);
      return new Response(clip(Number(runwayBodies[task - 1]!.duration)));
    }
    if (url.startsWith("https://api.elevenlabs.io/v1/text-to-speech/fake-voice")) {
      speechBodies.push(body);
      return new Response(voice);
    }
    throw new Error(`Unexpected network call: ${url}`);
  }) as typeof fetch;

  const { default: Fastify } = await import("fastify");
  const { registerProjectRoutes } = await import("./projects.js");
  const { prisma } = await import("../lib/prisma.js");
  const app = Fastify();
  await registerProjectRoutes(app);
  let projectId = "";

  const post = async (path: string, payload?: object) => {
    const res = await app.inject({ method: "POST", url: path, ...(payload ? { payload } : {}) });
    assert.ok(res.statusCode < 300, `${path} -> ${res.statusCode} ${res.body}`);
    return res.json();
  };

  try {
    const { project } = await post("/projects", {
      title: "Offline provider workflow",
      sourceStory: "Mara finds a letter her brother hid before he vanished, and learns he is still alive.",
      sourceLanguage: "en",
      targetLanguage: "en",
      mode: "short",
      stylePreset: "vertical_drama_default",
      targetDurationSec: 30,
      outputPipeline: "performance_video",
      providerSelections: {
        planning: "anthropic",
        scenePlanning: "anthropic",
        image: "openai",
        video: "runway",
        narration: "elevenlabs",
      },
    });
    projectId = project.id;
    await post(`/projects/${projectId}/pipeline/start`);

    let uploaded = false;
    let status = "running";
    for (let i = 0; i < 20 && status === "running"; i++) {
      const advanced = await post(`/projects/${projectId}/pipeline/advance`);
      status = advanced.run?.status ?? status;
      if (!uploaded) {
        const characters = await prisma.character.findMany({ where: { projectId } });
        for (const character of characters) {
          await post(`/projects/${projectId}/characters/${character.id}/references`, {
            fileName: "portrait.png",
            mimeType: "image/png",
            dataBase64: portrait.toString("base64"),
          });
          uploaded = true;
        }
      }
    }

    const errors = await prisma.pipelineEvent.findMany({ where: { projectId, level: { in: ["warn", "error"] } } });
    const detail = JSON.stringify(errors.map((e) => [e.stage, e.message, e.payload])).slice(0, 3000);
    assert.equal(status, "completed", detail);

    // OpenAI is used for scene images only, and every Claude schema obeys the structured-output rules.
    assert.ok(calls.filter((url) => url.includes("openai")).every((url) => url.endsWith("/v1/images/edits")));
    assert.ok(claudeSchemas.length > 0);
    assert.equal(claudeSchemas.length, 4, "planning, continuity, script, scene planning");
    for (const schema of claudeSchemas) assert.doesNotMatch(schema, /"additionalProperties":\{/);
    const character = await prisma.character.findFirstOrThrow({ where: { projectId } });
    assert.deepEqual(character.appearanceTraits, { detail: "fake" });

    // Each scene sends its own generated starting frame to Runway, using only documented fields.
    const sceneCount = await prisma.scene.count({ where: { episode: { projectId } } });
    assert.equal(runwayBodies.length, sceneCount);
    assert.equal(imageCalls, sceneCount);
    for (const body of runwayBodies) {
      assert.equal(body.endpoint, "image_to_video");
      assert.match(String(body.promptImage), /^data:image\/jpeg;base64,/);
      assert.equal(body.ratio, "720:1280");
      assert.equal("position" in body, false);
      assert.ok(Number(body.duration) >= 5 && Number(body.duration) <= 10, "clip length follows the narration");
    }
    assert.equal(speechBodies.length, sceneCount);
    const billedSec = runwayBodies.reduce((total, body) => total + Number(body.duration), 0);
    const characters = speechBodies.reduce((total, body) => total + String(body.text).length, 0);
    console.log(`billedVideoSec=${billedSec} speechCharacters=${characters}`);
    assert.ok(speechBodies.every((body) => !("language_code" in body)));

    const subtitles = await prisma.asset.count({ where: { projectId, assetType: "subtitle_track", status: "ready" } });
    assert.equal(subtitles, sceneCount);
    const final = await prisma.asset.findFirstOrThrow({ where: { projectId, assetType: "final_mp4", status: "ready" } });
    const path = resolve(work, "assets", final.uri.slice("asset:///".length));
    const probe = JSON.parse(
      execFileSync("ffprobe", ["-v", "error", "-show_streams", "-show_format", "-of", "json", path]).toString(),
    ) as { streams: Array<{ codec_type: string }>; format: { duration: string } };
    assert.deepEqual(probe.streams.map((s) => s.codec_type).sort(), ["audio", "video"]);
    assert.ok(Number(probe.format.duration) > 10, probe.format.duration);
    ffmpeg("-v", "error", "-i", path, "-f", "null", "-"); // Full decode: the file plays through.
    console.log(`scenes=${sceneCount} finalDurationSec=${probe.format.duration}`);
  } finally {
    globalThis.fetch = originalFetch;
    globalThis.setTimeout = originalSetTimeout;
    await app.close();
    if (projectId) await prisma.project.delete({ where: { id: projectId } });
    await prisma.$disconnect();
    rmSync(work, { recursive: true, force: true });
  }
});

/** Minimal schema-conforming answers, shaped by what each stage asks for. */
function fakeClaude(schema: any, request: any): unknown {
  const props = schema.properties;
  const map = [{ key: "detail", value: "fake" }];
  if (props.episodes) {
    return {
      summary: "A sister follows a hidden letter.",
      premise: "A missing brother left a trail.",
      tone: "tense",
      dramaticArc: map,
      episodes: Array.from({ length: request.totalParts }, (_, p) => ({
        title: `Part ${p + 1}`,
        hook: "The letter is dated tomorrow.",
        ending: "A knock at the door.",
        scenes: Array.from({ length: request.scenesPerPart }, (_, s) => ({
          sceneNumber: s + 1,
          beatType: "beat",
          sceneSummary: `Mara reads line ${s + 1} of the letter.`,
        })),
      })),
    };
  }
  if (props.characters) {
    return {
      characters: [
        {
          name: "Mara",
          role: "protagonist",
          appearanceTraits: map,
          wardrobeTraits: map,
          personalityTraits: map,
        },
      ],
      locations: [{ name: "Kitchen", description: "A small kitchen at night.", visualTraits: map }],
      knownSecrets: [],
      unresolvedConflicts: [],
      relationshipStates: [],
      emotionalStates: map,
      wardrobeStates: map,
      locationStates: map,
    };
  }
  const inputs: Array<{ sceneId: string }> = request.scenes ?? request.sceneInputs;
  const isScript = Boolean(props.scenes.items.properties.narration);
  return {
    scenes: inputs.map(({ sceneId }) =>
      isScript
        ? {
            sceneId,
            prompt: "Mara at the table with the letter.",
            fallbackPrompt: "Mara holds the letter.",
            narration: "Mara opens the letter her brother hid.",
            dialogue: ["He is alive."],
            subtitleLines: ["He is alive."],
            estimatedDurationSec: 5,
          }
        : {
            sceneId,
            prompt: "Mara at the table with the letter.",
            fallbackPrompt: "Mara holds the letter.",
            shotType: "close_up",
            cameraMove: "slow_push_in",
            transitionHint: "cut",
            emotionTag: "tense",
            fallbackVariant: "static",
          },
    ),
  };
}
