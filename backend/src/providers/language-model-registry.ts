import { stableHash } from "../lib/cache-key.js";
import { serverEnv } from "../config/env.js";
import { AnthropicLanguageModelAdapter } from "./anthropic-language-model-adapter.js";
import { OpenAiLanguageModelAdapter } from "./openai-language-model-adapter.js";
import {
  LanguageModelError,
  LANGUAGE_MODEL_CAPABILITY,
  type LanguageModelProvider,
  type LanguageModelRequest,
  type LanguageModelResult,
  type LanguageModelPurpose,
} from "./language-model.js";

export type LanguageModelProviderFactory = (config: {
  model?: string;
  purpose: LanguageModelPurpose;
  provider: string;
  apiKey?: string;
}) => LanguageModelProvider;

const providerFactories = new Map<string, LanguageModelProviderFactory>();

export function registerLanguageModelProvider(name: string, factory: LanguageModelProviderFactory): () => void {
  const normalized = name.trim().toLowerCase();
  if (!normalized) throw new Error("Language-model provider name is required");
  providerFactories.set(normalized, factory);
  return () => providerFactories.delete(normalized);
}

function modelForPurpose(purpose: LanguageModelPurpose, providerName: string): string | undefined {
  if (providerName === "anthropic") {
    return (
      process.env[`ANTHROPIC_${purpose.toUpperCase()}_MODEL`]?.trim() ||
      serverEnv.ANTHROPIC_MODEL
    );
  }
  const genericPurpose =
    process.env[`LANGUAGE_MODEL_${purpose.toUpperCase()}_MODEL`]?.trim() ||
    process.env[`LANGUAGE_MODEL_MODEL_${purpose.toUpperCase()}`]?.trim();
  if (genericPurpose) return genericPurpose;
  const generic = process.env.LANGUAGE_MODEL_MODEL?.trim();
  if (generic) return generic;
  if (providerName !== "openai") return undefined;
  if (purpose === "continuity") return process.env.OPENAI_CONTINUITY_MODEL?.trim() || process.env.OPENAI_PLANNING_MODEL?.trim() || "gpt-4o-mini";
  if (purpose === "script") return process.env.OPENAI_SCRIPT_MODEL?.trim() || process.env.OPENAI_PLANNING_MODEL?.trim() || "gpt-4o-mini";
  if (purpose === "scene_planning") return process.env.OPENAI_SCENE_PLANNER_MODEL?.trim() || process.env.OPENAI_SCRIPT_MODEL?.trim() || process.env.OPENAI_PLANNING_MODEL?.trim() || "gpt-4o-mini";
  return process.env.OPENAI_PLANNING_MODEL?.trim() || "gpt-4o-mini";
}

class FallbackLanguageModelProvider implements LanguageModelProvider {
  readonly metadata;
  constructor(
    private readonly primary: LanguageModelProvider,
    private readonly fallback: LanguageModelProvider,
  ) {
    this.metadata = {
      ...primary.metadata,
      identity: {
        ...primary.metadata.identity,
        configurationFingerprint: stableHash({
          primary: primary.metadata.identity,
          fallback: fallback.metadata.identity,
        }),
      },
    };
  }
  validateConfiguration(): void {
    this.primary.validateConfiguration();
    this.fallback.validateConfiguration();
  }
  async generate<T>(request: LanguageModelRequest<T>): Promise<LanguageModelResult<T>> {
    try {
      return await this.primary.generate(request);
    } catch (error) {
      if (error instanceof LanguageModelError && !error.retryable) throw error;
      const result = await this.fallback.generate(request);
      return {
        ...result,
        provenance: {
          ...result.provenance,
          routing: {
            route: "fallback",
            primaryProvider: this.primary.metadata.identity.provider,
            primaryFailure: {
              code: error instanceof LanguageModelError ? error.code : "unknown",
              message: error instanceof Error ? error.message : String(error),
            },
          },
        },
        generation: {
          ...result.generation,
          provenance: {
            ...result.generation.provenance,
            routing: {
              route: "fallback",
              primaryProvider: this.primary.metadata.identity.provider,
              primaryFailure: {
                code: error instanceof LanguageModelError ? error.code : "unknown",
                message: error instanceof Error ? error.message : String(error),
              },
            },
          },
        },
      };
    }
  }
}

export type LanguageModelResolution = {
  provider: LanguageModelProvider;
  identity: LanguageModelProvider["metadata"]["identity"];
};

export type LanguageModelResolver = (purpose: LanguageModelPurpose) => LanguageModelResolution | null;

export function resolveLanguageModelProvider(
  purpose: LanguageModelPurpose,
  overrides: {
    providerName?: string;
    apiKey?: string;
    providerFactory?: (model: string, apiKey: string) => LanguageModelProvider;
    fallbackFactory?: (model: string | undefined, apiKey: string) => LanguageModelProvider;
  } = {},
): LanguageModelResolution | null {
  const configuredProvider =
    overrides.providerName?.trim().toLowerCase() ||
    process.env.LANGUAGE_MODEL_PROVIDER?.trim().toLowerCase() ||
    "auto";
  const providerName = configuredProvider === "auto" ? "openai" : configuredProvider;
  const model = modelForPurpose(purpose, providerName);
  if (providerName === "heuristic" || providerName === "off") return null;
  const configuredApiKey =
    overrides.apiKey ??
    (providerName === "anthropic"
      ? serverEnv.ANTHROPIC_API_KEY
      : providerName === "openai"
        ? serverEnv.OPENAI_API_KEY
        : undefined);
  const apiKey = configuredApiKey?.trim();
  let primary: LanguageModelProvider;
  if (overrides.providerFactory) {
    primary = overrides.providerFactory(model ?? "", apiKey ?? "");
  } else if (providerName === "openai") {
    if (!apiKey) {
      if (overrides.providerName) {
        throw new LanguageModelError("OPENAI_API_KEY is required for the selected OpenAI provider", "configuration_error", {
          provider: "openai",
          retryable: false,
        });
      }
      return null;
    }
    if (!model) {
      throw new LanguageModelError(
        "OpenAI language-model model is not configured",
        "configuration_error",
        { provider: "openai", retryable: false },
      );
    }
    primary = new OpenAiLanguageModelAdapter({ model, apiKey });
  } else if (providerName === "anthropic") {
    if (!apiKey) {
      if (overrides.providerName) {
        throw new LanguageModelError("ANTHROPIC_API_KEY is required for the selected Claude provider", "configuration_error", {
          provider: "anthropic",
          retryable: false,
        });
      }
      return null;
    }
    primary = new AnthropicLanguageModelAdapter({ model, apiKey });
  } else {
    const factory = providerFactories.get(providerName);
    if (!factory) {
      throw new LanguageModelError(
        `Language-model provider "${providerName}" is not registered`,
        "configuration_error",
        { provider: providerName, retryable: false },
      );
    }
    primary = factory({ model, purpose, provider: providerName, apiKey });
  }
  const fallback = overrides.fallbackFactory?.(model, apiKey ?? "");
  const provider = fallback ? new FallbackLanguageModelProvider(primary, fallback) : primary;
  provider.validateConfiguration();
  return { provider, identity: { ...provider.metadata.identity, capability: LANGUAGE_MODEL_CAPABILITY } };
}

export function withLanguageModelFallback(
  primary: LanguageModelProvider,
  fallback: LanguageModelProvider,
): LanguageModelProvider {
  return new FallbackLanguageModelProvider(primary, fallback);
}