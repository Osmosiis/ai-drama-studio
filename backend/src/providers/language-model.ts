import { z, type ZodType } from "zod";

export const LANGUAGE_MODEL_CAPABILITY = "language_model" as const;

export type LanguageModelFailureCode =
  | "configuration_error"
  | "authentication_error"
  | "invalid_request"
  | "malformed_output"
  | "schema_validation_failure"
  | "context_limit"
  | "rate_limit"
  | "timeout"
  | "provider_unavailable"
  | "retryable_generation_failure"
  | "non_retryable_generation_failure";

export type LanguageModelPurpose =
  | "planning"
  | "continuity"
  | "script"
  | "scene_planning";

export type LanguageModelRequest<T> = {
  system: string;
  user: string;
  schema: ZodType<T>;
  purpose: LanguageModelPurpose;
  language?: string;
  temperature?: number;
  maxOutputTokens?: number;
  model?: string;
  retry?: { attempt: number; maxAttempts: number };
  trace?: { correlationId?: string; projectId?: string };
  promptIdentity: { id: string; version: string; fingerprint: string };
  schemaIdentity: { id: string; version: string; fingerprint: string };
  meaningfulParameters?: Record<string, unknown>;
};

export type LanguageModelAttemptContext = Pick<
  LanguageModelRequest<unknown>,
  "purpose" | "promptIdentity" | "schemaIdentity" | "meaningfulParameters"
>;
export type LanguageModelAttemptObserver = (context: LanguageModelAttemptContext) => void;

export type LanguageModelGenerationDescriptor = {
  capability: typeof LANGUAGE_MODEL_CAPABILITY;
  purpose: LanguageModelPurpose;
  provider: string | null;
  model: string | null;
  configurationFingerprint?: string;
  promptIdentity: LanguageModelRequest<unknown>["promptIdentity"];
  schemaIdentity: LanguageModelRequest<unknown>["schemaIdentity"];
  parameters?: Record<string, unknown>;
  usage?: { inputTokens?: number; outputTokens?: number; totalTokens?: number };
  warnings: string[];
  provenance: Record<string, unknown>;
};

export type LanguageModelResult<T> = {
  value: T;
  provider: string;
  model: string;
  configurationFingerprint?: string;
  usage?: { inputTokens?: number; outputTokens?: number; totalTokens?: number };
  warnings: string[];
  provenance: Record<string, unknown>;
  generation: LanguageModelGenerationDescriptor;
};

export type LanguageModelMetadata = {
  identity: {
    capability: typeof LANGUAGE_MODEL_CAPABILITY;
    provider: string;
    model: string;
    configurationFingerprint?: string;
  };
  supports: {
    structuredOutput: boolean;
    maxContextTokens?: number;
    maxOutputTokens?: number;
  };
};

export class LanguageModelError extends Error {
  readonly code: LanguageModelFailureCode;
  readonly retryable: boolean;
  readonly provider?: string;
  readonly providerCode?: string;
  readonly model?: string;
  readonly attemptContext?: LanguageModelAttemptContext;

  constructor(
    message: string,
    code: LanguageModelFailureCode,
    options?: {
      retryable?: boolean;
      provider?: string;
      providerCode?: string;
      model?: string;
      cause?: unknown;
      attemptContext?: LanguageModelAttemptContext;
    },
  ) {
    super(message, options?.cause ? { cause: options.cause } : undefined);
    this.name = "LanguageModelError";
    this.code = code;
    this.retryable =
      options?.retryable ??
      (code === "rate_limit" ||
        code === "timeout" ||
        code === "provider_unavailable" ||
        code === "retryable_generation_failure");
    this.provider = options?.provider;
    this.providerCode = options?.providerCode;
    this.model = options?.model;
    this.attemptContext = options?.attemptContext;
  }
}

export function attachLanguageModelAttemptContext(
  cause: unknown,
  context: LanguageModelAttemptContext,
): LanguageModelError {
  const error = cause instanceof LanguageModelError
    ? cause
    : normalizeLanguageModelError(cause);
  return new LanguageModelError(error.message, error.code, {
    retryable: error.retryable,
    provider: error.provider,
    providerCode: error.providerCode,
    model: error.model,
    cause: error,
    attemptContext: context,
  });
}

export function normalizeLanguageModelError(
  cause: unknown,
  provider = "unknown",
): LanguageModelError {
  if (cause instanceof LanguageModelError) return cause;
  const message = cause instanceof Error ? cause.message : String(cause);
  const code: LanguageModelFailureCode = /\b(401|403)\b/.test(message)
    ? "authentication_error"
    : /\b(413)\b|context.{0,20}limit|too many tokens/i.test(message)
      ? "context_limit"
      : /\b(400|404|409|422)\b/.test(message)
        ? "invalid_request"
        : /\b429\b/.test(message)
          ? "rate_limit"
          : /\b(408|504)\b|timeout/i.test(message)
            ? "timeout"
            : /\b5\d\d\b/.test(message)
              ? "provider_unavailable"
              : "retryable_generation_failure";
  return new LanguageModelError(message, code, {
    provider,
    cause,
    retryable: !["authentication_error", "invalid_request", "context_limit"].includes(code),
  });
}

export function shouldRetryLanguageModelError(cause: unknown): boolean {
  return !(cause instanceof LanguageModelError && !cause.retryable);
}

export interface LanguageModelProvider {
  readonly metadata: LanguageModelMetadata;
  validateConfiguration(): void;
  generate<T>(request: LanguageModelRequest<T>): Promise<LanguageModelResult<T>>;
}

export const unknownStructuredSchema = z.unknown();