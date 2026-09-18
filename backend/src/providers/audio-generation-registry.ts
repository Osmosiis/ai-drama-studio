import {
  AudioProviderError,
  SPEECH_GENERATION_CAPABILITY,
  type SpeechGenerationProvider,
  type SpeechGenerationRequest,
  type SpeechGenerationResult,
  type SpeechProviderMetadata,
} from "./audio-generation.js";
import { HeuristicSpeechGenerationAdapter } from "../audio-generation/adapters/heuristic-speech-generation-adapter.js";
import { buildLegacyAudioCacheKey, stableHash } from "../lib/cache-key.js";

export type LegacyAudioCacheInput = Parameters<typeof buildLegacyAudioCacheKey>[0];
export type LegacyAudioCacheEligibility = {
  provider: string;
  model: string;
  buildCacheKey: (input: LegacyAudioCacheInput) => string;
};
export type AudioProviderResolution = {
  provider: SpeechGenerationProvider;
  identity: SpeechProviderMetadata["identity"];
  legacyAudioCache?: LegacyAudioCacheEligibility;
};

export type AudioGenerationRegistryOverrides = {
  configuredProvider?: "auto" | "heuristic";
  heuristicFactory?: () => SpeechGenerationProvider;
  legacyAudioCache?: LegacyAudioCacheEligibility;
};

class FallbackSpeechGenerationProvider implements SpeechGenerationProvider {
  readonly metadata: SpeechProviderMetadata;

  constructor(
    private readonly primary: SpeechGenerationProvider,
    private readonly fallback: SpeechGenerationProvider,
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

  async generate(request: SpeechGenerationRequest): Promise<SpeechGenerationResult> {
    try {
      return await this.primary.generate(request);
    } catch (error) {
      if (error instanceof AudioProviderError && !error.retryable) throw error;
      const fallbackProvider = this.fallback.metadata.identity.provider;
      const stripMapping = (selection: SpeechGenerationRequest["voices"]["narrator"]) =>
        selection.selectedProviderMapping?.provider === fallbackProvider
          ? selection
          : { ...selection, selectedProviderMapping: undefined };
      const fallbackRequest = {
        ...request,
        voices: {
          narrator: stripMapping(request.voices.narrator),
          characters: request.voices.characters.map(stripMapping),
        },
      };
      const fallbackResult = await this.fallback.generate(fallbackRequest);
      return {
        ...fallbackResult,
        provenance: {
          ...fallbackResult.provenance,
          routing: {
            route: "fallback",
            primaryProvider: this.primary.metadata.identity.provider,
            primaryFailure:
              error instanceof AudioProviderError
                ? {
                    code: error.code,
                    retryable: error.retryable,
                    provider: error.provider ?? this.primary.metadata.identity.provider,
                    providerCode: error.providerCode ?? null,
                    message: error.message,
                  }
                : {
                    code: "unknown",
                    retryable: true,
                    provider: this.primary.metadata.identity.provider,
                    message: error instanceof Error ? error.message : String(error),
                  },
          },
        },
      };
    }
  }
}

export function resolveAudioGenerationProvider(
  overrides: AudioGenerationRegistryOverrides = {},
): AudioProviderResolution {
  const configured = overrides.configuredProvider ?? "heuristic";
  const heuristicFactory = overrides.heuristicFactory ?? (() => new HeuristicSpeechGenerationAdapter());
  if (configured === "heuristic" || configured === "auto") {
    const provider = heuristicFactory();
    provider.validateConfiguration();
    const legacyAudioCache =
      overrides.legacyAudioCache ??
      (provider.metadata.identity.provider === "heuristic" &&
      provider.metadata.identity.model === "local-audio-wave-v1"
        ? {
            provider: "heuristic",
            model: "heuristic-audio-json-v1",
            buildCacheKey: buildLegacyAudioCacheKey,
          }
        : undefined);
    return {
      provider,
      identity: { ...provider.metadata.identity, capability: SPEECH_GENERATION_CAPABILITY },
      ...(legacyAudioCache ? { legacyAudioCache } : {}),
    };
  }
  throw new AudioProviderError(
    `Unsupported audio provider configuration: ${configured}`,
    "configuration_error",
  );
}

export function withAudioFallback(
  primary: SpeechGenerationProvider,
  fallback: SpeechGenerationProvider,
): SpeechGenerationProvider {
  return new FallbackSpeechGenerationProvider(primary, fallback);
}