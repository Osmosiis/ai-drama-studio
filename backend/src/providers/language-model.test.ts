import assert from "node:assert/strict";
import test from "node:test";
import { z } from "zod";
import {
  LanguageModelError,
  normalizeLanguageModelError,
  type LanguageModelProvider,
  type LanguageModelRequest,
  type LanguageModelResult,
} from "./language-model.js";
import { OpenAiLanguageModelAdapter } from "./openai-language-model-adapter.js";
import {
  registerLanguageModelProvider,
  resolveLanguageModelProvider,
  withLanguageModelFallback,
} from "./language-model-registry.js";

const schema = z.object({ answer: z.string() });
const requestMeta = {
  promptIdentity: { id: "test.prompt", version: "1", fingerprint: "prompt-hash" },
  schemaIdentity: { id: "test.schema", version: "1", fingerprint: "schema-hash" },
};

function response(body: unknown, _ok = true, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

test("OpenAI adapter validates structured JSON and exposes identity/usage", async () => {
  let requestBody: Record<string, unknown> | undefined;
  const provider = new OpenAiLanguageModelAdapter({
    apiKey: "test-key",
    model: "test-model",
    fetchImpl: async (_input, init) => {
      requestBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return response({
        choices: [{ message: { content: JSON.stringify({ answer: "ok" }) } }],
        usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 },
      });
    },
  });
  const result = await provider.generate({
    system: "system",
    user: "user",
    schema,
    purpose: "planning",
    temperature: 0.4,
    maxOutputTokens: 50,
    ...requestMeta,
  });
  assert.deepEqual(result.value, { answer: "ok" });
  assert.equal(result.provider, "openai");
  assert.equal(result.model, "test-model");
  assert.equal(result.usage?.totalTokens, 5);
  assert.equal((requestBody?.response_format as { type: string }).type, "json_object");
  const changedModel = new OpenAiLanguageModelAdapter({ apiKey: "test-key", model: "other-model" });
  assert.notEqual(provider.metadata.identity.configurationFingerprint, changedModel.metadata.identity.configurationFingerprint);
});

test("adapter normalizes malformed JSON and schema failures", async () => {
  const malformed = new OpenAiLanguageModelAdapter({
    apiKey: "test-key",
    model: "test-model",
    fetchImpl: async () => response({ choices: [{ message: { content: "{" } }] }),
  });
  await assert.rejects(
    () => malformed.generate({ system: "", user: "", schema, purpose: "script", ...requestMeta }),
    (error: unknown) => error instanceof LanguageModelError && error.code === "malformed_output",
  );
  const invalid = new OpenAiLanguageModelAdapter({
    apiKey: "test-key",
    model: "test-model",
    fetchImpl: async () =>
      response({ choices: [{ message: { content: JSON.stringify({ answer: 3 }) } }] }),
  });
  await assert.rejects(
    () => invalid.generate({ system: "", user: "", schema, purpose: "script", ...requestMeta }),
    (error: unknown) => error instanceof LanguageModelError && error.code === "schema_validation_failure",
  );
});

test("registry preserves per-stage model selection and missing configuration", () => {
  const missing = resolveLanguageModelProvider("planning", { apiKey: "" });
  assert.equal(missing, null);
  const resolved = resolveLanguageModelProvider("scene_planning", {
    apiKey: "test-key",
    providerFactory: (model, key) => {
      assert.equal(key, "test-key");
      assert.equal(model, "gpt-4o-mini");
      return {
        metadata: {
          identity: { capability: "language_model", provider: "fake", model },
          supports: { structuredOutput: true },
        },
        validateConfiguration() {},
        async generate(request: { schema: typeof schema }): Promise<never> {
          throw new Error(String(request.schema));
        },
      } as unknown as LanguageModelProvider;
    },
  });
  assert.equal(resolved?.identity.provider, "fake");
});

test("auto/openai route preserves legacy per-stage model precedence", () => {
  const names = [
    "LANGUAGE_MODEL_PROVIDER",
    "LANGUAGE_MODEL_MODEL",
    "LANGUAGE_MODEL_CONTINUITY_MODEL",
    "LANGUAGE_MODEL_SCRIPT_MODEL",
    "LANGUAGE_MODEL_SCENE_PLANNING_MODEL",
    "OPENAI_PLANNING_MODEL",
    "OPENAI_CONTINUITY_MODEL",
    "OPENAI_SCRIPT_MODEL",
    "OPENAI_SCENE_PLANNER_MODEL",
  ] as const;
  const previous = new Map(names.map((name) => [name, process.env[name]]));
  try {
    for (const name of names) delete process.env[name];
    process.env.LANGUAGE_MODEL_PROVIDER = "auto";
    process.env.OPENAI_PLANNING_MODEL = "planning-legacy";
    process.env.OPENAI_CONTINUITY_MODEL = "continuity-legacy";
    process.env.OPENAI_SCRIPT_MODEL = "script-legacy";
    process.env.OPENAI_SCENE_PLANNER_MODEL = "scene-legacy";
    const expected = new Map([
      ["planning", "planning-legacy"],
      ["continuity", "continuity-legacy"],
      ["script", "script-legacy"],
      ["scene_planning", "scene-legacy"],
    ]);
    for (const purpose of ["planning", "continuity", "script", "scene_planning"] as const) {
      const resolution = resolveLanguageModelProvider(purpose, {
        apiKey: "test-key",
        providerFactory: (model) => ({
          metadata: {
            identity: { capability: "language_model", provider: "legacy-test", model },
            supports: { structuredOutput: true },
          },
          validateConfiguration() {},
          async generate() {
            throw new Error("not called");
          },
        }),
      });
      assert.equal(resolution?.identity.model, expected.get(purpose));
    }
  } finally {
    for (const name of names) {
      const value = previous.get(name);
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
});

test("registry resolves a registered non-OpenAI provider without an OpenAI key", () => {
  const previousProvider = process.env.LANGUAGE_MODEL_PROVIDER;
  const previousModel = process.env.LANGUAGE_MODEL_MODEL;
  const previousKey = process.env.OPENAI_API_KEY;
  const restore = () => {
    if (previousProvider === undefined) delete process.env.LANGUAGE_MODEL_PROVIDER;
    else process.env.LANGUAGE_MODEL_PROVIDER = previousProvider;
    if (previousModel === undefined) delete process.env.LANGUAGE_MODEL_MODEL;
    else process.env.LANGUAGE_MODEL_MODEL = previousModel;
    if (previousKey === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = previousKey;
  };
  try {
    delete process.env.OPENAI_API_KEY;
    process.env.LANGUAGE_MODEL_PROVIDER = "alternate-test";
    process.env.LANGUAGE_MODEL_MODEL = "alternate-model";
    const unregister = registerLanguageModelProvider("alternate-test", (config) => ({
      metadata: {
        identity: { capability: "language_model", provider: config.provider, model: config.model ?? "alternate-default" },
        supports: { structuredOutput: true },
      },
      validateConfiguration() {},
      async generate() {
        throw new Error("not called");
      },
    }));
    const resolution = resolveLanguageModelProvider("scene_planning");
    assert.equal(resolution?.identity.provider, "alternate-test");
    assert.equal(resolution?.identity.model, "alternate-model");
    unregister();
  } finally {
    restore();
  }
});

test("registered providers do not receive OpenAI defaults when no generic model is configured", () => {
  const names = [
    "LANGUAGE_MODEL_PROVIDER",
    "LANGUAGE_MODEL_MODEL",
    "LANGUAGE_MODEL_SCENE_PLANNING_MODEL",
    "LANGUAGE_MODEL_MODEL_SCENE_PLANNING",
    "OPENAI_API_KEY",
  ] as const;
  const previous = new Map(names.map((name) => [name, process.env[name]]));
  try {
    for (const name of names) delete process.env[name];
    process.env.LANGUAGE_MODEL_PROVIDER = "alternate-required";
    const unregister = registerLanguageModelProvider("alternate-required", (config) => {
      assert.equal(config.model, undefined);
      throw new LanguageModelError("alternate model is required", "configuration_error", {
        provider: "alternate-required",
        retryable: false,
      });
    });
    assert.throws(
      () => resolveLanguageModelProvider("scene_planning"),
      (error: unknown) => error instanceof LanguageModelError && error.code === "configuration_error",
    );
    unregister();
  } finally {
    for (const name of names) {
      const value = previous.get(name);
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
});

test("normalized failures preserve retry policy", () => {
  const timeout = normalizeLanguageModelError(new Error("504 timeout"), "fake");
  assert.equal(timeout.code, "timeout");
  assert.equal(timeout.retryable, true);
  const context = normalizeLanguageModelError(new Error("413 context limit"), "fake");
  assert.equal(context.code, "context_limit");
  assert.equal(context.retryable, false);
});

test("language-model fallback only handles retryable failures and records provenance", async () => {
  const make = (name: string, failure?: LanguageModelError): LanguageModelProvider => ({
    metadata: {
      identity: { capability: "language_model", provider: name, model: `${name}-v1` },
      supports: { structuredOutput: true },
    },
    validateConfiguration() {},
    async generate<T>(request: LanguageModelRequest<T>): Promise<LanguageModelResult<T>> {
      if (failure) throw failure;
      return {
        value: request.schema.parse({ answer: "fallback" }) as T,
        provider: name,
        model: `${name}-v1`,
        configurationFingerprint: `${name}-config`,
        warnings: [],
        provenance: {},
        generation: {
          capability: "language_model",
          purpose: request.purpose,
          provider: name,
          model: `${name}-v1`,
          configurationFingerprint: `${name}-config`,
          promptIdentity: request.promptIdentity,
          schemaIdentity: request.schemaIdentity,
          warnings: [],
          provenance: {},
        },
      };
    },
  });
  const provider = withLanguageModelFallback(
    make("primary", new LanguageModelError("busy", "timeout")),
    make("fallback"),
  );
  const result = await provider.generate({
    system: "",
    user: "",
    schema,
    purpose: "planning",
    ...requestMeta,
  });
  assert.equal(result.provider, "fallback");
  assert.equal(result.model, "fallback-v1");
  assert.equal(result.configurationFingerprint, "fallback-config");
  assert.equal((result.provenance.routing as { route: string }).route, "fallback");
  assert.equal((result.generation.provenance.routing as { route: string }).route, "fallback");
  const blocked = withLanguageModelFallback(
    make("primary", new LanguageModelError("bad request", "invalid_request")),
    make("fallback"),
  );
  await assert.rejects(() => blocked.generate({ system: "", user: "", schema, purpose: "planning", ...requestMeta }), /bad request/);
});