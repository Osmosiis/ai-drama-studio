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

export type VideoReferenceAsset = {
  uri: string;
  absolutePath?: string;
  identity?: string;
  characterId?: string;
  characterName?: string;
};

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
  sourceImageAssets?: VideoReferenceAsset[];
  referenceImageAssets?: VideoReferenceAsset[];
  requireImageToVideo?: boolean;
  requireReferenceImages?: boolean;
  /** Collect this already-submitted job instead of submitting (and paying for) a new one. */
  resumeProviderJobId?: string;
  onJobSubmitted?: (providerJobId: string) => Promise<void>;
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

export type VideoGenerationCompletedResult = {
  jobStatus: "succeeded";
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
  progress?: number;
  outputMetadata?: Record<string, unknown>;
  warnings: string[];
  provenance: Record<string, unknown>;
};

export type VideoGenerationPendingResult = {
  jobStatus: "submitted" | "processing";
  provider: string;
  model: string;
  configurationFingerprint?: string;
  providerJobId: string;
  progress?: number;
  outputMetadata?: Record<string, unknown>;
  warnings: string[];
  provenance: Record<string, unknown>;
};

export type VideoGenerationOutcome =
  | VideoGenerationCompletedResult
  | VideoGenerationPendingResult;

export type VideoGenerationResult = VideoGenerationCompletedResult;

export type VideoJobPollResult = {
  provider: string;
  model: string;
  providerJobId: string;
  jobStatus: VideoJobStatus;
  progress?: number;
  outputMetadata?: Record<string, unknown>;
  failureReason?: string;
};

export function isCompletedVideoResult(
  outcome: VideoGenerationOutcome,
): outcome is VideoGenerationCompletedResult {
  return outcome.jobStatus === "succeeded";
}

export type VideoProviderIdentity = {
  capability: typeof VIDEO_GENERATION_CAPABILITY;
  provider: string;
  model: string;
  configurationFingerprint?: string;
};

export type VideoProviderMetadata = {
  identity: VideoProviderIdentity;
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
  readonly provider?: string;
  readonly providerCode?: string;

  constructor(
    message: string,
    readonly code: VideoFailureCode,
    options?: { retryable?: boolean; provider?: string; providerCode?: string; cause?: unknown },
  ) {
    super(message, options?.cause ? { cause: options.cause } : undefined);
    this.name = "VideoProviderError";
    this.retryable =
      options?.retryable ??
      ["rate_limit", "timeout", "provider_unavailable", "retryable_generation_failure"].includes(code);
    this.provider = options?.provider;
    this.providerCode = options?.providerCode;
  }
}

export function normalizeVideoProviderError(
  cause: unknown,
  provider = "unknown",
): VideoProviderError {
  if (cause instanceof VideoProviderError) return cause;
  const message = cause instanceof Error ? cause.message : String(cause);
  const providerCode =
    cause && typeof cause === "object" && "code" in cause && typeof (cause as { code: unknown }).code === "string"
      ? (cause as { code: string }).code
      : undefined;

  const code: VideoFailureCode =
    providerCode === "PROVIDER_OFF" || providerCode === "PROVIDER_CONFIGURATION"
      ? "configuration_error"
      : providerCode === "PROVIDER_STUB"
        ? "non_retryable_generation_failure"
        : providerCode === "PROVIDER_UNSUPPORTED"
          ? "unsupported_capability"
          : /\b(401|403)\b|unauthoriz|invalid api key/i.test(message)
            ? "authentication_error"
            : /moderation|safety|content.?policy|policy.?violation/i.test(message)
              ? "moderation_rejection"
              : /invalid.*(reference|source image)|reference.*invalid/i.test(message)
                ? "invalid_reference"
                : /unsupported.*duration|duration.*unsupported/i.test(message)
                  ? "unsupported_duration"
                  : /unsupported.*aspect|aspect.*unsupported/i.test(message)
                    ? "unsupported_aspect_ratio"
                    : /\b(404|405)\b|endpoint_unsupported|capability_unsupported|unsupported|unknown model/i.test(message)
                      ? "unsupported_capability"
                      : /job_failed|cancelled|canceled/i.test(message)
                        ? "provider_job_failure"
                        : /invalid_json|empty_response/i.test(message)
                          ? "non_retryable_generation_failure"
                          : /\b(400|409|422)\b/i.test(message)
                            ? "invalid_request"
                            : /\b429\b|rate.?limit/i.test(message)
                              ? "rate_limit"
                              : /\b(408|504)\b|timeout/i.test(message)
                                ? "timeout"
                                : /\b5\d\d\b/i.test(message)
                                  ? "provider_unavailable"
                                  : "retryable_generation_failure";

  const retryable = [
    "rate_limit",
    "timeout",
    "provider_unavailable",
    "retryable_generation_failure",
  ].includes(code);

  return new VideoProviderError(message, code, {
    provider,
    providerCode,
    cause,
    retryable,
  });
}

export function shouldRetryVideoProviderError(cause: unknown): boolean {
  return !(cause instanceof VideoProviderError && !cause.retryable);
}

export function normalizeVideoJobStatus(rawStatus: string | null | undefined): VideoJobStatus {
  const s = (rawStatus ?? "").trim().toLowerCase();
  if (s === "queued" || s === "submitted" || s === "pending" || s === "throttled") return "submitted";
  if (s === "in_progress" || s === "processing" || s === "running") return "processing";
  if (s === "succeeded" || s === "completed" || s === "done" || s === "ready") return "succeeded";
  if (s === "cancelled" || s === "canceled") return "cancelled";
  return "failed";
}

export function validateVideoRequestCapabilities(
  provider: VideoGenerationProvider,
  request: VideoGenerationRequest,
): { request: VideoGenerationRequest; warnings: string[] } {
  const { supports, identity } = provider.metadata;
  const warnings: string[] = [];

  const needsImageToVideo =
    request.requireImageToVideo === true ||
    (Array.isArray(request.sourceImageAssets) && request.sourceImageAssets.length > 0 && request.requireImageToVideo !== false);

  if (needsImageToVideo && !supports.imageToVideo) {
    throw new VideoProviderError(
      `Video provider "${identity.provider}" does not support image-to-video generation`,
      "unsupported_capability",
      { retryable: false, provider: identity.provider },
    );
  }

  if (!needsImageToVideo && !supports.textToVideo) {
    throw new VideoProviderError(
      `Video provider "${identity.provider}" does not support text-to-video generation`,
      "unsupported_capability",
      { retryable: false, provider: identity.provider },
    );
  }

  let effectiveReferences = request.referenceImageAssets;
  if (Array.isArray(request.referenceImageAssets) && request.referenceImageAssets.length > 0 && !supports.referenceImages) {
    if (request.requireReferenceImages) {
      throw new VideoProviderError(
        `Video provider "${identity.provider}" does not support reference image conditioning`,
        "unsupported_capability",
        { retryable: false, provider: identity.provider },
      );
    }
    effectiveReferences = undefined;
    warnings.push(`provider_omitted_optional_reference_images:${identity.provider}`);
  }

  if (
    request.aspectRatio &&
    Array.isArray(supports.aspectRatios) &&
    supports.aspectRatios.length > 0 &&
    !supports.aspectRatios.includes(request.aspectRatio)
  ) {
    throw new VideoProviderError(
      `Video provider "${identity.provider}" does not support aspect ratio ${request.aspectRatio}`,
      "unsupported_aspect_ratio",
      { retryable: false, provider: identity.provider },
    );
  }

  if (request.targetDurationSec !== undefined && supports.durationRangeSec) {
    const { min, max } = supports.durationRangeSec;
    if (
      (min !== undefined && request.targetDurationSec < min) ||
      (max !== undefined && request.targetDurationSec > max)
    ) {
      throw new VideoProviderError(
        `Video provider "${identity.provider}" does not support target duration ${request.targetDurationSec}s`,
        "unsupported_duration",
        { retryable: false, provider: identity.provider },
      );
    }
  }

  if (
    request.dimensions &&
    Array.isArray(supports.resolutions) &&
    supports.resolutions.length > 0 &&
    !supports.resolutions.some(
      (r) => r.width === request.dimensions?.width && r.height === request.dimensions?.height,
    )
  ) {
    throw new VideoProviderError(
      `Video provider "${identity.provider}" does not support resolution ${request.dimensions.width}x${request.dimensions.height}`,
      "unsupported_capability",
      { retryable: false, provider: identity.provider },
    );
  }

  if (request.seed !== undefined && !supports.seed) {
    throw new VideoProviderError(
      `Video provider "${identity.provider}" does not support deterministic seed control`,
      "unsupported_capability",
      { retryable: false, provider: identity.provider },
    );
  }

  return {
    request:
      effectiveReferences === request.referenceImageAssets
        ? request
        : { ...request, referenceImageAssets: effectiveReferences },
    warnings,
  };
}

export interface VideoGenerationProvider {
  readonly metadata: VideoProviderMetadata;
  validateConfiguration(): void;
  generate(request: VideoGenerationRequest): Promise<VideoGenerationOutcome>;
  getJobStatus?(providerJobId: string): Promise<VideoJobPollResult>;
  cancelJob?(providerJobId: string): Promise<void>;
}
