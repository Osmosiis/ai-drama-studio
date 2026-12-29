import { stableHash } from "../lib/cache-key.js";
import { isPaidProviderGenerationEnabled } from "../config/env.js";
import {
  LanguageModelError,
  LANGUAGE_MODEL_CAPABILITY,
  normalizeLanguageModelError,
  type LanguageModelProvider,
  type LanguageModelRequest,
  type LanguageModelResult,
  type LanguageModelMetadata,
} from "./language-model.js";

type FetchLike = typeof fetch;

export class OpenAiLanguageModelAdapter implements LanguageModelProvider {
  readonly metadata: LanguageModelMetadata;

  constructor(
    private readonly config: {
      apiKey?: string;
      model: string;
      fetchImpl?: FetchLike;
      endpoint?: string;
    },
  ) {
    const endpoint = config.endpoint ?? "https://api.openai.com/v1/chat/completions";
    const fingerprint = stableHash({ endpoint, model: config.model });
    this.metadata = {
      identity: {
        capability: LANGUAGE_MODEL_CAPABILITY,
        provider: "openai",
        model: config.model,
        configurationFingerprint: fingerprint,
      },
      supports: { structuredOutput: true },
    };
  }

  validateConfiguration(): void {
    if (!isPaidProviderGenerationEnabled()) {
      throw new LanguageModelError(
        "Paid provider calls are disabled until a concrete test and spend limit are authorized",
        "configuration_error",
        { provider: "openai", retryable: false },
      );
    }
    if (!this.config.apiKey?.trim()) {
      throw new LanguageModelError(
        "OPENAI_API_KEY is required for language-model generation",
        "configuration_error",
        { provider: "openai" },
      );
    }
  }

  async generate<T>(request: LanguageModelRequest<T>): Promise<LanguageModelResult<T>> {
    this.validateConfiguration();
    const fetchImpl = this.config.fetchImpl ?? fetch;
    const response = await fetchImpl(this.config.endpoint ?? "https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${this.config.apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: request.model ?? this.metadata.identity.model,
        temperature: request.temperature,
        max_tokens: request.maxOutputTokens,
        response_format: { type: "json_object" },
        messages: [
          { role: "system", content: request.system },
          { role: "user", content: request.user },
        ],
      }),
    }).catch((cause) => {
      throw normalizeLanguageModelError(cause, "openai");
    });

    if (!response.ok) {
      const body = await response.text();
      throw normalizeLanguageModelError(
        new Error(`OpenAI language-model request failed: ${response.status} ${body.slice(0, 500)}`),
        "openai",
      );
    }

    let data: {
      choices?: { message?: { content?: string } }[];
      usage?: {
        prompt_tokens?: number;
        completion_tokens?: number;
        total_tokens?: number;
        inputTokens?: number;
        outputTokens?: number;
        totalTokens?: number;
      };
    };
    try {
      data = (await response.json()) as typeof data;
    } catch (cause) {
      throw new LanguageModelError("Language-model response was not valid JSON", "malformed_output", {
        provider: "openai",
        cause,
        retryable: false,
      });
    }
    const raw = data.choices?.[0]?.message?.content;
    if (!raw) {
      throw new LanguageModelError("Language-model returned empty content", "malformed_output", {
        provider: "openai",
        retryable: false,
      });
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch (cause) {
      throw new LanguageModelError("Language-model returned malformed JSON", "malformed_output", {
        provider: "openai",
        cause,
        retryable: false,
      });
    }
    const validated = request.schema.safeParse(parsed);
    if (!validated.success) {
      throw new LanguageModelError("Language-model structured output failed schema validation", "schema_validation_failure", {
        provider: "openai",
        cause: validated.error,
        retryable: false,
      });
    }
    const usage = data.usage
      ? {
          inputTokens: data.usage.prompt_tokens ?? data.usage.inputTokens,
          outputTokens: data.usage.completion_tokens ?? data.usage.outputTokens,
          totalTokens: data.usage.total_tokens ?? data.usage.totalTokens,
        }
      : undefined;
    const parameters = {
      temperature: request.temperature,
      maxOutputTokens: request.maxOutputTokens,
      structuredOutput: true,
    };
    const provenance = {
      capability: LANGUAGE_MODEL_CAPABILITY,
      purpose: request.purpose,
      promptIdentity: request.promptIdentity,
      schemaIdentity: request.schemaIdentity,
      parameters,
    };
    return {
      value: validated.data,
      provider: this.metadata.identity.provider,
      model: request.model ?? this.metadata.identity.model,
      configurationFingerprint: this.metadata.identity.configurationFingerprint,
      usage,
      warnings: [],
      provenance,
      generation: {
        capability: LANGUAGE_MODEL_CAPABILITY,
        purpose: request.purpose,
        provider: this.metadata.identity.provider,
        model: request.model ?? this.metadata.identity.model,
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