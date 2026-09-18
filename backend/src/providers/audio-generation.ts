import type { Scene } from "@prisma/client";

export const SPEECH_GENERATION_CAPABILITY = "speech_generation" as const;

export type AudioProviderFailureCode =
  | "configuration_error"
  | "authentication_error"
  | "invalid_request"
  | "unsupported_voice_or_language"
  | "rate_limit"
  | "timeout"
  | "provider_unavailable"
  | "retryable_generation_failure"
  | "non_retryable_generation_failure";

export type AudioTimingSegment = {
  startSec: number;
  endSec: number;
  text?: string;
  speaker?: string;
};

export type AudioTiming = {
  durationSec: number;
  segments?: AudioTimingSegment[];
  words?: AudioTimingSegment[];
  characters?: AudioTimingSegment[];
  alignment: "none" | "segment" | "word" | "character";
};

export type EngineVoiceProfile = {
  canonicalId: string;
  displayName?: string;
  role?: string;
  language: string;
  paceBaseline?: number;
  pitchBaseline?: number;
  styleTags?: string[];
};

export type EngineVoiceSelection = {
  profile: EngineVoiceProfile;
  selectedProviderMapping?: {
    provider: string;
    providerVoiceId: string;
    model?: string;
    fallbackProviderVoiceIds?: string[];
  };
};

export type SpeechGenerationVoiceSet = {
  narrator: EngineVoiceSelection;
  characters: EngineVoiceSelection[];
};

export type SpeechGenerationRequest = {
  outputRoot: string;
  projectId: string;
  scene: Scene;
  text: string;
  dialogue: string[];
  sourceLanguage: string;
  targetLanguage: string;
  voices: SpeechGenerationVoiceSet;
  narratorRole: "narrator" | "character" | "mixed";
  speakingStyle?: string[];
  speakingPace?: "slow" | "medium" | "fast";
  emotion?: string;
  speakingRate?: number;
  speechMarkup?: string;
  spokenScript?: string;
  deliveryMarkup?: Record<string, unknown>;
  outputFormat: "wav" | "mp3" | "aac" | "opus";
  targetDurationSec?: number;
  attempt: number;
  variant: "primary" | "fallback";
};

export type SpeechGenerationResult = {
  uri: string;
  bytes: number;
  format: "wav" | "mp3" | "aac" | "opus";
  durationSec: number;
  timing: AudioTiming;
  provider: string;
  model: string;
  voiceIdentity: string;
  configurationFingerprint?: string;
  generationSource: string;
  generationModel: string;
  warnings?: string[];
  providerJobId?: string;
  cost?: { amount?: number; currency?: string; unit?: string };
  provenance?: Record<string, unknown>;
};

export type SpeechProviderMetadata = {
  identity: {
    capability: typeof SPEECH_GENERATION_CAPABILITY;
    provider: string;
    model: string;
    configurationFingerprint?: string;
  };
  supports: {
    alignment: "none" | "segment" | "word" | "character";
    speechMarkup: boolean;
    multipleSpeakers: boolean;
    asynchronousJobs: boolean;
    costMetadata: boolean;
  };
};

export class AudioProviderError extends Error {
  readonly code: AudioProviderFailureCode;
  readonly retryable: boolean;
  readonly provider?: string;
  readonly providerCode?: string;

  constructor(
    message: string,
    code: AudioProviderFailureCode,
    options?: { retryable?: boolean; provider?: string; providerCode?: string; cause?: unknown },
  ) {
    super(message, options?.cause ? { cause: options.cause } : undefined);
    this.name = "AudioProviderError";
    this.code = code;
    this.retryable =
      options?.retryable ??
      (code === "rate_limit" ||
        code === "timeout" ||
        code === "provider_unavailable" ||
        code === "retryable_generation_failure");
    this.provider = options?.provider;
    this.providerCode = options?.providerCode;
  }
}

export function normalizeAudioProviderError(
  cause: unknown,
  provider = "unknown",
): AudioProviderError {
  if (cause instanceof AudioProviderError) return cause;
  const message = cause instanceof Error ? cause.message : String(cause);
  const code: AudioProviderFailureCode = /\b(401|403)\b/.test(message)
    ? "authentication_error"
    : /unsupported voice|unsupported language/i.test(message)
      ? "unsupported_voice_or_language"
      : /\b(400|404|409|422)\b/.test(message)
        ? "invalid_request"
        : /\b429\b/.test(message)
          ? "rate_limit"
          : /\b(408|504)\b|timeout/i.test(message)
            ? "timeout"
            : /\b5\d\d\b/.test(message)
              ? "provider_unavailable"
              : "retryable_generation_failure";
  return new AudioProviderError(message, code, {
    provider,
    cause,
    retryable:
      code !== "authentication_error" &&
      code !== "invalid_request" &&
      code !== "unsupported_voice_or_language",
  });
}

export function shouldRetryAudioProviderError(cause: unknown): boolean {
  return !(cause instanceof AudioProviderError && !cause.retryable);
}

export interface SpeechGenerationProvider {
  readonly metadata: SpeechProviderMetadata;
  validateConfiguration(): void;
  generate(request: SpeechGenerationRequest): Promise<SpeechGenerationResult>;
}