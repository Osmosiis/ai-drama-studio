import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { ElevenLabsSpeechGenerationAdapter } from "./elevenlabs-speech-generation-adapter.js";
import type { SpeechGenerationRequest } from "../../providers/audio-generation.js";

test("ElevenLabs adapter requests narration and converts it to the pipeline WAV format", async () => {
  const outputRoot = await mkdtemp(join(tmpdir(), "elevenlabs-adapter-test-"));
  let requestBody: Record<string, unknown> | undefined;
  let voiceUrl = "";
  const provider = new ElevenLabsSpeechGenerationAdapter({
    apiKey: "test-secret",
    voiceId: "voice-123",
    fetchImpl: async (input, init) => {
      voiceUrl = String(input);
      requestBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return new Response(new Uint8Array([1, 2, 3]), { status: 200 });
    },
    convertAudio: async (_mp3Path, wavPath) => {
      await writeFile(wavPath, new Uint8Array([82, 73, 70, 70]));
      return 2.5;
    },
  });
  const request = {
    outputRoot,
    projectId: "project-test",
    scene: { id: "scene-test" },
    text: "A narrator speaks.",
    spokenScript: "A narrator speaks.",
    dialogue: [],
    sourceLanguage: "en",
    targetLanguage: "en",
    voices: {
      narrator: {
        profile: { canonicalId: "engine:narrator", language: "en" },
      },
      characters: [],
    },
    narratorRole: "narrator",
    outputFormat: "wav",
    targetDurationSec: 3,
    attempt: 1,
    variant: "primary",
  } as unknown as SpeechGenerationRequest;

  try {
    const result = await provider.generate(request);
    assert.match(voiceUrl, /text-to-speech\/voice-123/);
    assert.equal(requestBody?.model_id, "eleven_multilingual_v2");
    assert.equal(result.provider, "elevenlabs");
    assert.equal(result.format, "wav");
    assert.equal(result.durationSec, 2.5);
    assert.equal(result.voiceIdentity, "engine:narrator");
  } finally {
    await rm(outputRoot, { recursive: true, force: true });
  }
});

