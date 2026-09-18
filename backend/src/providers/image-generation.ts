import type { Scene } from "@prisma/client";
import type { ContinuityForImage } from "../media-generation/character-reference-builder.js";
import type { CharacterReferenceResolveResult } from "../media-generation/character-reference-resolve.js";

export const IMAGE_GENERATION_CAPABILITY = "image_generation" as const;

export type ImageFailureClass =
  | "character_drift"
  | "environment_drift"
  | "framing_failure"
  | "low_emotional_clarity"
  | "motion_mismatch"
  | "provider_configuration_failure"
  | "provider_request_failure"
  | "provider_response_validation_failure";

export type ImageProviderFailureCode =
  | "configuration_error"
  | "authentication_error"
  | "invalid_request"
  | "rate_limit"
  | "timeout"
  | "provider_unavailable"
  | "retryable_generation_failure"
  | "non_retryable_generation_failure";

export type ImageProviderIdentity = {
  capability: typeof IMAGE_GENERATION_CAPABILITY;
  provider: string;
  model: string;
  configurationFingerprint?: string;
};

export type ImageGenerationRequest = {
  projectId: string;
  scene: Scene;
  prompt: string;
  variant: "primary" | "fallback";
  attempt: number;
  outputRoot: string;
  continuity?: ContinuityForImage;
  characterReferenceContext?: Pick<CharacterReferenceResolveResult, "fingerprint" | "portraits">;
  referenceImageAbsolutePaths?: string[];
};

export type ImageGenerationResult = {
  uri: string;
  width: number;
  height: number;
  format: "svg" | "png" | "webp";
  bytes: number;
  provider: string;
  model: string;
  configurationFingerprint?: string;
  validationPolicy: "standard" | "strict_raster";
  /** Compatibility provenance retained for existing assets and consumers. */
  generationSource: string;
  /** Compatibility provenance retained for existing asset metadata. */
  generationModel: string;
  /** Adapter-owned legacy metadata copied through without core interpretation. */
  compatibilityMetadata?: Record<string, unknown>;
  providerJobId?: string;
  cost?: { amount?: number; currency?: string; unit?: string };
};

export type ImageProviderMetadata = {
  identity: ImageProviderIdentity;
  supports: {
    conditionedReferences: boolean;
    asynchronousJobs: boolean;
    costMetadata: boolean;
  };
};

export class ImageProviderError extends Error {
  readonly code: ImageProviderFailureCode;
  readonly retryable: boolean;
  readonly provider?: string;
  readonly providerCode?: string;

  constructor(
    message: string,
    code: ImageProviderFailureCode,
    options?: {
      retryable?: boolean;
      provider?: string;
      providerCode?: string;
      cause?: unknown;
    },
  ) {
    super(message, options?.cause ? { cause: options.cause } : undefined);
    this.name = "ImageProviderError";
    this.code = code;
    this.retryable =
      options?.retryable ??
      (
        code === "rate_limit" ||
        code === "timeout" ||
        code === "provider_unavailable" ||
        code === "retryable_generation_failure"
      );
    this.provider = options?.provider;
    this.providerCode = options?.providerCode;
  }
}

export function normalizeImageProviderError(
  cause: unknown,
  provider = "unknown",
): ImageProviderError {
  if (cause instanceof ImageProviderError) return cause;
  const message = cause instanceof Error ? cause.message : String(cause);
  const status = /\b(401|403)\b/.test(message)
    ? "authentication_error"
    : /\b(400|404|409|422)\b/.test(message)
      ? "invalid_request"
      : /\b429\b/.test(message)
        ? "rate_limit"
        : /\b(408|504)\b|timeout/i.test(message)
          ? "timeout"
          : /\b(5\d\d)\b/.test(message)
            ? "provider_unavailable"
            : "retryable_generation_failure";
  return new ImageProviderError(message, status, {
    provider,
    cause,
    retryable: status !== "authentication_error" && status !== "invalid_request",
  });
}

export interface ImageGenerationProvider {
  readonly metadata: ImageProviderMetadata;
  validateConfiguration(): void;
  generate(request: ImageGenerationRequest): Promise<ImageGenerationResult>;
}