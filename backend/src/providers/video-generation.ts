export const VIDEO_GENERATION_CAPABILITY = "video_generation" as const;

export type VideoJobStatus = "submitted" | "processing" | "succeeded" | "failed" | "cancelled";

export type VideoFailureCode =
  | "configuration_error"
  | "authentication_error"
  | "invalid_request"
  | "unsupported_capability"
  | "unsupported_duration"
  | "unsupported_aspect_ratio"
  | "invalid_reference"
  | "rate_limit"
  | "timeout"
  | "provider_unavailable"
  | "moderation_rejection"
  | "provider_job_failure"
  | "retryable_generation_failure"
  | "non_retryable_generation_failure";

export type VideoGenerationRequest = {
  projectId: string;
  runId?: string;
  sceneId: string;
  prompt: string;
  negativePrompt?: string;
  targetDurationSec?: number;
  aspectRatio?: string;
  dimensions?: { width: number; height: number };
  profile?: string;
  sourceImageAssets?: Array<{ uri: string; absolutePath?: string; identity?: string }>;
  referenceImageAssets?: Array<{ uri: string; absolutePath?: string; identity?: string }>;
  continuity?: { characterIdentity?: string; locationIdentity?: string; fingerprint?: string };
  motionPlan?: Record<string, unknown>;
  cameraMovement?: string;
  shotType?: string;
  emotion?: string;
  quality?: string;
  seed?: number;
  attempt: number;
  variant: "primary" | "fallback";
  outputRoot: string;
};

export type VideoGenerationResult = {
  uri: string;
  absolutePath: string;
  bytes: number;
  format: "mp4" | "webm" | "mov";
  durationSec?: number;
  width?: number;
  height?: number;
  provider: string;
  model: string;
  configurationFingerprint?: string;
  providerJobId?: string;
  jobStatus: VideoJobStatus;
  progress?: number;
  outputMetadata?: Record<string, unknown>;
  warnings: string[];
  provenance: Record<string, unknown>;
};

export type VideoProviderMetadata = {
  identity: {
    capability: typeof VIDEO_GENERATION_CAPABILITY;
    provider: string;
    model: string;
    configurationFingerprint?: string;
  };
  supports: {
    textToVideo: boolean;
    imageToVideo: boolean;
    referenceImages: boolean;
    aspectRatios?: string[];
    durationRangeSec?: { min?: number; max?: number };
    resolutions?: Array<{ width: number; height: number }>;
    audioGeneration: boolean;
    seed: boolean;
    motionControls: boolean;
    asynchronousJobs: boolean;
    polling: boolean;
    webhooks: boolean;
  };
};

export class VideoProviderError extends Error {
  readonly retryable: boolean;
  constructor(
    message: string,
    readonly code: VideoFailureCode,
    options?: { retryable?: boolean; provider?: string; providerCode?: string; cause?: unknown },
  ) {
    super(message, options?.cause ? { cause: options.cause } : undefined);
    this.name = "VideoProviderError";
    this.retryable =
      options?.retryable ??
      ["rate_limit", "timeout", "provider_unavailable", "provider_job_failure", "retryable_generation_failure"].includes(code);
    this.provider = options?.provider;
    this.providerCode = options?.providerCode;
  }
  readonly provider?: string;
  readonly providerCode?: string;
}

export function normalizeVideoProviderError(cause: unknown, provider = "unknown"): VideoProviderError {
  if (cause instanceof VideoProviderError) return cause;
  const message = cause instanceof Error ? cause.message : String(cause);
  const code: VideoFailureCode = /\b(401|403)\b/.test(message)
    ? "authentication_error"
    : /unsupported.*duration/i.test(message)
      ? "unsupported_duration"
      : /unsupported.*aspect/i.test(message)
        ? "unsupported_aspect_ratio"
        : /unsupported|unknown model/i.test(message)
          ? "unsupported_capability"
          : /\b(400|404|409|422)\b/.test(message)
            ? "invalid_request"
            : /\b429\b/.test(message)
              ? "rate_limit"
              : /\b(408|504)\b|timeout/i.test(message)
                ? "timeout"
                : /\b5\d\d\b/.test(message)
                  ? "provider_unavailable"
                  : "retryable_generation_failure";
  return new VideoProviderError(message, code, {
    provider,
    cause,
    retryable: !["authentication_error", "invalid_request", "unsupported_capability", "unsupported_duration", "unsupported_aspect_ratio"].includes(code),
  });
}

export interface VideoGenerationProvider {
  readonly metadata: VideoProviderMetadata;
  validateConfiguration(): void;
  generate(request: VideoGenerationRequest): Promise<VideoGenerationResult>;
}