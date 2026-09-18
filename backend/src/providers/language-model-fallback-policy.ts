import {
  LANGUAGE_MODEL_CAPABILITY,
  normalizeLanguageModelError,
  type LanguageModelAttemptContext,
  type LanguageModelError,
  type LanguageModelGenerationDescriptor,
} from "./language-model.js";

const strictCodes = new Set([
  "authentication_error",
  "configuration_error",
  "invalid_request",
  "context_limit",
  "non_retryable_generation_failure",
]);

export type HeuristicFallbackDecision = {
  useHeuristic: boolean;
  descriptor: LanguageModelGenerationDescriptor;
};

export function decideHeuristicFallback(
  context: LanguageModelAttemptContext,
  failure?: unknown,
): HeuristicFallbackDecision {
  const normalized = failure ? normalizeLanguageModelError(failure) : undefined;
  if (normalized && strictCodes.has(normalized.code)) {
    throw normalized;
  }
  const route = normalized ? "heuristic_fallback" : "intentional_heuristic";
  return {
    useHeuristic: true,
    descriptor: {
      capability: LANGUAGE_MODEL_CAPABILITY,
      purpose: context.purpose,
      provider: null,
      model: null,
      promptIdentity: context.promptIdentity,
      schemaIdentity: context.schemaIdentity,
      parameters: context.meaningfulParameters,
      warnings: [],
      provenance: {
        route,
        failure: normalized
          ? {
              code: normalized.code,
              retryable: normalized.retryable,
              provider: normalized.provider ?? null,
              providerCode: normalized.providerCode ?? null,
              model: normalized.model ?? null,
              message: normalized.message,
            }
          : null,
      },
    },
  };
}

export function attemptContextFromError(
  error: unknown,
  fallback: LanguageModelAttemptContext,
): LanguageModelAttemptContext {
  return (error as LanguageModelError | undefined)?.attemptContext ?? fallback;
}