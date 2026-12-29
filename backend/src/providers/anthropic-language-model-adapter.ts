import { stableHash } from "../lib/cache-key.js";
import { isPaidProviderGenerationEnabled, serverEnv } from "../config/env.js";
import {
  LanguageModelError,
  LANGUAGE_MODEL_CAPABILITY,
  normalizeLanguageModelError,
  type LanguageModelMetadata,
  type LanguageModelProvider,
  type LanguageModelRequest,
  type LanguageModelResult,
} from "./language-model.js";

type JsonSchema = Record<string, unknown>;
type ZodInternals = {
  _def: {
    typeName?: string;
    innerType?: ZodInternals;
    schema?: ZodInternals;
    type?: ZodInternals;
    options?: ZodInternals[];
    values?: unknown[];
    value?: unknown;
    shape?: () => Record<string, ZodInternals>;
    checks?: Array<{ kind?: string }>;
    keyType?: ZodInternals;
    valueType?: ZodInternals;
    element?: ZodInternals;
  };
  isOptional?: () => boolean;
};

function toJsonSchema(schema: unknown): JsonSchema {
  const value = schema as ZodInternals;
  const def = value?._def;
  switch (def?.typeName) {
    case "ZodOptional":
    case "ZodDefault":
    case "ZodCatch":
      return toJsonSchema(def.innerType ?? def.type);
    case "ZodNullable":
      return { anyOf: [toJsonSchema(def.innerType ?? def.type), { type: "null" }] };
    case "ZodString":
      return { type: "string" };
    case "ZodNumber":
      return { type: def.checks?.some((check) => check.kind === "int") ? "integer" : "number" };
    case "ZodBoolean":
      return { type: "boolean" };
    case "ZodEnum":
      return { type: "string", enum: def.values ?? [] };
    case "ZodNativeEnum":
      return { enum: Object.values(def.values ?? []).filter((item) => typeof item !== "number") };
    case "ZodLiteral":
      return { const: def.value };
    case "ZodArray":
      return { type: "array", items: toJsonSchema(def.type ?? def.element) };
    case "ZodObject": {
      const shape = def.shape?.() ?? {};
      const properties: Record<string, JsonSchema> = {};
      const required: string[] = [];
      for (const [key, child] of Object.entries(shape)) {
        properties[key] = toJsonSchema(child);
        if (!child.isOptional?.()) required.push(key);
      }
      return {
        type: "object",
        properties,
        ...(required.length ? { required } : {}),
        additionalProperties: false,
      };
    }
    case "ZodRecord":
      // Claude cannot fill arbitrary keys, so maps travel as key/value pairs.
      return {
        type: "array",
        items: {
          type: "object",
          properties: { key: { type: "string" }, value: { type: "string" } },
          required: ["key", "value"],
          additionalProperties: false,
        },
      };
    case "ZodUnion":
      return { anyOf: (def.options ?? []).map(toJsonSchema) };
    case "ZodAny":
    case "ZodUnknown":
      return { type: "string" };
    default:
      throw new LanguageModelError(
        `Anthropic structured output does not support schema type "${def?.typeName ?? "unknown"}"`,
        "configuration_error",
        { provider: "anthropic", retryable: false },
      );
  }
}

/** Reverses the key/value encoding used for maps before Zod validation. */
function decodeMaps(value: unknown, schema: unknown): unknown {
  const def = (schema as ZodInternals)?._def;
  if (value === null || value === undefined || !def) return value;
  switch (def.typeName) {
    case "ZodOptional":
    case "ZodNullable":
    case "ZodDefault":
    case "ZodCatch":
      return decodeMaps(value, def.innerType ?? def.type);
    case "ZodRecord":
      return Array.isArray(value)
        ? Object.fromEntries(value.map((e) => [String((e as { key: unknown }).key), (e as { value: unknown }).value]))
        : value;
    case "ZodArray":
      return Array.isArray(value) ? value.map((item) => decodeMaps(item, def.type ?? def.element)) : value;
    case "ZodObject": {
      const shape = def.shape?.() ?? {};
      return Object.fromEntries(
        Object.entries(value as Record<string, unknown>).map(([k, v]) => [k, shape[k] ? decodeMaps(v, shape[k]) : v]),
      );
    }
    default:
      return value;
  }
}

export class AnthropicLanguageModelAdapter implements LanguageModelProvider {
  readonly metadata: LanguageModelMetadata;

  constructor(
    private readonly config: {
      apiKey?: string;
      model?: string;
      apiVersion?: string;
      endpoint?: string;
      fetchImpl?: typeof fetch;
    } = {},
  ) {
    const model = config.model?.trim() || serverEnv.ANTHROPIC_MODEL;
    const endpoint = config.endpoint ?? "https://api.anthropic.com/v1/messages";
    this.metadata = {
      identity: {
        capability: LANGUAGE_MODEL_CAPABILITY,
        provider: "anthropic",
        model,
        configurationFingerprint: stableHash({ endpoint, model }),
      },
      supports: { structuredOutput: true },
    };
  }

  validateConfiguration(): void {
    if (!isPaidProviderGenerationEnabled()) {
      throw new LanguageModelError(
        "Paid provider calls are disabled until a concrete test and spend limit are authorized",
        "configuration_error",
        { provider: "anthropic", retryable: false },
      );
    }
    if (!(this.config.apiKey ?? serverEnv.ANTHROPIC_API_KEY)?.trim()) {
      throw new LanguageModelError(
        "ANTHROPIC_API_KEY is required for Claude language-model generation",
        "configuration_error",
        { provider: "anthropic", retryable: false },
      );
    }
  }

  async generate<T>(request: LanguageModelRequest<T>): Promise<LanguageModelResult<T>> {
    this.validateConfiguration();
    let schema: JsonSchema;
    try {
      schema = toJsonSchema(request.schema);
    } catch (cause) {
      if (cause instanceof LanguageModelError) throw cause;
      throw new LanguageModelError("Unable to convert structured-output schema for Claude", "configuration_error", {
        provider: "anthropic",
        retryable: false,
        cause,
      });
    }

    const response = await (this.config.fetchImpl ?? fetch)(
      this.config.endpoint ?? "https://api.anthropic.com/v1/messages",
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-api-key": (this.config.apiKey ?? serverEnv.ANTHROPIC_API_KEY)!.trim(),
          "anthropic-version": this.config.apiVersion ?? "2026-10-21",
        },
        body: JSON.stringify({
          model: request.model ?? this.metadata.identity.model,
          // Sonnet 5.6 always thinks, and thinking counts toward this ceiling.
          max_tokens: request.maxOutputTokens ?? 8192,
          system: request.system,
          messages: [{ role: "user", content: request.user }],
          output_config: {
            effort: "low",
            format: {
              type: "json_schema",
              schema,
            },
          },
        }),
      },
    ).catch((cause) => {
      throw normalizeLanguageModelError(cause, "anthropic");
    });

    if (!response.ok) {
      const details = (await response.text()).slice(0, 500);
      throw normalizeLanguageModelError(
        new Error(`Claude language-model request failed: ${response.status} ${details}`),
        "anthropic",
      );
    }

    const data = (await response.json()) as {
      content?: Array<{ type?: string; text?: string }>;
      usage?: { input_tokens?: number; output_tokens?: number };
      model?: string;
      stop_reason?: string;
    };
    if (data.stop_reason && data.stop_reason !== "end_turn") {
      throw new LanguageModelError(`Claude did not finish structured output (${data.stop_reason})`, "malformed_output", {
        provider: "anthropic",
        providerCode: data.stop_reason,
        retryable: false,
      });
    }
    const raw = data.content?.find((block) => block.type === "text")?.text;
    if (!raw) {
      throw new LanguageModelError("Claude returned empty structured output", "malformed_output", {
        provider: "anthropic",
        retryable: false,
      });
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch (cause) {
      throw new LanguageModelError("Claude returned malformed JSON", "malformed_output", {
        provider: "anthropic",
        retryable: false,
        cause,
      });
    }
    const validated = request.schema.safeParse(decodeMaps(parsed, request.schema));
    if (!validated.success) {
      throw new LanguageModelError("Claude structured output failed schema validation", "schema_validation_failure", {
        provider: "anthropic",
        retryable: false,
        cause: validated.error,
      });
    }

    const model = data.model ?? request.model ?? this.metadata.identity.model;
    const usage = data.usage
      ? {
          inputTokens: data.usage.input_tokens,
          outputTokens: data.usage.output_tokens,
          totalTokens:
            data.usage.input_tokens !== undefined && data.usage.output_tokens !== undefined
              ? data.usage.input_tokens + data.usage.output_tokens
              : undefined,
        }
      : undefined;
    const parameters = { maxOutputTokens: request.maxOutputTokens ?? 8192, structuredOutput: true };
    const provenance = {
      capability: LANGUAGE_MODEL_CAPABILITY,
      purpose: request.purpose,
      promptIdentity: request.promptIdentity,
      schemaIdentity: request.schemaIdentity,
      parameters,
    };
    return {
      value: validated.data,
      provider: "anthropic",
      model,
      configurationFingerprint: this.metadata.identity.configurationFingerprint,
      usage,
      warnings: [],
      provenance,
      generation: {
        capability: LANGUAGE_MODEL_CAPABILITY,
        purpose: request.purpose,
        provider: "anthropic",
        model,
        configurationFingerprint: this.metadata.identity.configurationFingerprint,
        promptIdentity: request.promptIdentity,
        schemaIdentity: request.schemaIdentity,
        parameters,
        usage,
        warnings: [],
        provenance,
      },
    };
  }
}
