import assert from "node:assert/strict";
import test from "node:test";

test("with paid generation disabled, configured providers refuse before any network call", async () => {
  process.env.PAID_PROVIDER_GENERATION_ENABLED = "false";
  const { AnthropicLanguageModelAdapter } = await import("./anthropic-language-model-adapter.js");
  const { RunwayVideoGenerationAdapter } = await import("../performance-video/runway-video-generation-adapter.js");
  const { ElevenLabsSpeechGenerationAdapter } = await import(
    "../audio-generation/adapters/elevenlabs-speech-generation-adapter.js"
  );
  for (const provider of [
    new AnthropicLanguageModelAdapter({ apiKey: "fake" }),
    new RunwayVideoGenerationAdapter({ apiKey: "fake" }),
    new ElevenLabsSpeechGenerationAdapter({ apiKey: "fake", voiceId: "fake" }),
  ]) {
    assert.throws(() => provider.validateConfiguration(), /Paid provider calls are disabled/);
  }
});
