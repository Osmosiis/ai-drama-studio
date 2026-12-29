// Preloaded by `pnpm test`: strips provider credentials and blocks real network calls.
for (const key of ["OPENAI_API_KEY", "ANTHROPIC_API_KEY", "RUNWAY_API_KEY", "ELEVENLABS_API_KEY", "ELEVENLABS_VOICE_ID"]) {
  delete process.env[key];
}
globalThis.fetch = async (input) => {
  throw new Error(`Network access is blocked in tests: ${String(input?.url ?? input).split("?")[0]}`);
};
