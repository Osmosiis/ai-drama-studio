import type { ProjectProviderSelections } from "@ai-drama/contracts";
import {
  resolveLanguageModelProvider,
  type LanguageModelResolver,
} from "./language-model-registry.js";
import {
  LanguageModelError,
  normalizeLanguageModelError,
  type LanguageModelPurpose,
  type LanguageModelProvider,
} from "./language-model.js";

function lockProviderSelection(provider: LanguageModelProvider): LanguageModelProvider {
  return {
    metadata: provider.metadata,
    validateConfiguration: () => provider.validateConfiguration(),
    async generate(request) {
      try {
        return await provider.generate(request);
      } catch (cause) {
        const normalized = normalizeLanguageModelError(cause, provider.metadata.identity.provider);
        throw new LanguageModelError(
          `Selected provider ${provider.metadata.identity.provider} failed: ${normalized.message}`,
          "non_retryable_generation_failure",
          {
            retryable: false,
            provider: normalized.provider ?? provider.metadata.identity.provider,
            providerCode: normalized.providerCode ?? normalized.code,
            model: normalized.model ?? provider.metadata.identity.model,
            cause: normalized,
          },
        );
      }
    },
  };
}

function selectionsFromJson(value: unknown): ProjectProviderSelections | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as ProjectProviderSelections;
}

export function projectLanguageModelResolver(providerSelections: unknown): LanguageModelResolver {
  const selections = selectionsFromJson(providerSelections);
  return (purpose: LanguageModelPurpose) => {
    if (!selections) return resolveLanguageModelProvider(purpose);
    const selected =
      purpose === "scene_planning" ? selections.scenePlanning : selections.planning;
    if (!selected) {
      throw new LanguageModelError(
        `Choose a provider for ${purpose === "scene_planning" ? "scene planning" : "story planning and scriptwriting"}`,
        "configuration_error",
        { retryable: false },
      );
    }
    const resolution = resolveLanguageModelProvider(purpose, { providerName: selected });
    return resolution ? { ...resolution, provider: lockProviderSelection(resolution.provider) } : null;
  };
}
