import type { ProjectProviderSelections } from "@ai-drama/contracts";
import { runPaidAttempt } from "../budget/paid-attempts.js";
import {
  resolveLanguageModelProvider,
  type LanguageModelResolver,
} from "./language-model-registry.js";
import {
  LanguageModelError,
  normalizeLanguageModelError,
  type LanguageModelGenerationDescriptor,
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

/** Counts every paid request for a project stage against the durable attempt limit. */
function limitPaidRequests(
  resolution: ReturnType<LanguageModelResolver>,
  projectId: string | undefined,
  purpose: LanguageModelPurpose,
): ReturnType<LanguageModelResolver> {
  if (!resolution || !projectId) return resolution;
  const { provider } = resolution;
  return {
    ...resolution,
    provider: {
      metadata: provider.metadata,
      validateConfiguration: () => provider.validateConfiguration(),
      generate: (request) =>
        runPaidAttempt(
          {
            projectId,
            scopeId: projectId,
            capability: purpose,
            provider: provider.metadata.identity.provider,
            model: provider.metadata.identity.model,
          },
          () => provider.generate(request),
        ),
    },
  };
}

function selectionsFromJson(value: unknown): ProjectProviderSelections | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as ProjectProviderSelections;
}

export function projectLanguageModelResolver(
  providerSelections: unknown,
  projectId?: string,
): LanguageModelResolver {
  const selections = selectionsFromJson(providerSelections);
  return (purpose: LanguageModelPurpose) => {
    if (!selections) return limitPaidRequests(resolveLanguageModelProvider(purpose), projectId, purpose);
    const selected =
      purpose === "scene_planning" ? selections.scenePlanning : selections.planning;
    if (!selected) {
      throw new LanguageModelError(
        `Choose a provider for ${purpose === "scene_planning" ? "scene planning" : "story planning and scriptwriting"}`,
        "configuration_error",
        { retryable: false },
      );
    }
    const resolution = limitPaidRequests(
      resolveLanguageModelProvider(purpose, { providerName: selected }),
      projectId,
      purpose,
    );
    return resolution ? { ...resolution, provider: lockProviderSelection(resolution.provider) } : null;
  };
}

/** Output that fails a stage's own domain checks must not be replaced by heuristic text. */
export function assertSelectedLanguageModelUsed(
  providerSelections: unknown,
  purpose: LanguageModelPurpose,
  generation: LanguageModelGenerationDescriptor | undefined,
): void {
  const selections = selectionsFromJson(providerSelections);
  const selected = purpose === "scene_planning" ? selections?.scenePlanning : selections?.planning;
  if (!selected || selected === "heuristic" || generation?.provider === selected) return;
  const failure = generation?.provenance.failure as { message?: string } | null | undefined;
  throw new LanguageModelError(
    `Selected provider ${selected} did not produce usable output: ${failure?.message ?? "no result"}`,
    "non_retryable_generation_failure",
    { retryable: false, provider: selected },
  );
}
