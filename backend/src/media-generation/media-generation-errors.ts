/** Structured failures for scene visual generation (strict production; no silent SVG downgrade). */

export const MediaFailureCode = {
  PROVIDER_CONFIGURATION: "provider_configuration_failure",
  PROVIDER_REQUEST: "provider_request_failure",
  PROVIDER_RESPONSE_VALIDATION: "provider_response_validation_failure",
} as const;

export type MediaFailureCodeType = (typeof MediaFailureCode)[keyof typeof MediaFailureCode];

export class MediaGenerationError extends Error {
  readonly code: MediaFailureCodeType;

  constructor(message: string, code: MediaFailureCodeType, options?: { cause?: unknown }) {
    super(message);
    this.name = "MediaGenerationError";
    this.code = code;
    if (options?.cause !== undefined) {
      (this as Error & { cause?: unknown }).cause = options.cause;
    }
  }
}
