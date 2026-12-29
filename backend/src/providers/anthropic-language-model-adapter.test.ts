import assert from "node:assert/strict";
import test from "node:test";
import { z } from "zod";
import { AnthropicLanguageModelAdapter } from "./anthropic-language-model-adapter.js";

const schema = z.object({
  answer: z.string(),
  optional: z.string().optional(),
});

test("Claude adapter sends schema-constrained request and validates returned JSON", async () => {
  let requestBody: Record<string, unknown> | undefined;
  let requestHeaders: HeadersInit | undefined;
  const provider = new AnthropicLanguageModelAdapter({
    apiKey: "test-secret",
    model: "claude-sonnet-5-6",
    fetchImpl: async (_input, init) => {
      requestHeaders = init?.headers;
      requestBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return new Response(
        JSON.stringify({
          model: "claude-sonnet-5-6",
          content: [{ type: "text", text: '{"answer":"ready"}' }],
          usage: { input_tokens: 4, output_tokens: 2 },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    },
  });

  const result = await provider.generate({
    system: "Return structured output",
    user: "Answer",
    schema,
    purpose: "planning",
    promptIdentity: { id: "test.prompt", version: "1", fingerprint: "p" },
    schemaIdentity: { id: "test.schema", version: "1", fingerprint: "s" },
  });
  const outputConfig = requestBody?.output_config as {
    format: { schema: { required?: string[]; properties: Record<string, unknown> } };
  };

  assert.deepEqual(result.value, { answer: "ready" });
  assert.equal(result.provider, "anthropic");
  assert.equal(result.usage?.totalTokens, 6);
  assert.equal(new Headers(requestHeaders).get("x-api-key"), "test-secret");
  assert.deepEqual(outputConfig.format.schema.required, ["answer"]);
  assert.ok("additionalProperties" in outputConfig.format.schema);
});

