/** Structured failure codes for core media paths (audio, subtitles, assembly mix/render/concat). */

export const CoreMediaFailureCode = {
  CONFIGURATION: "configuration_failure",
  PROVIDER_REQUEST: "provider_request_failure",
  OUTPUT_VALIDATION: "output_validation_failure",
  RENDER: "render_failure",
  MIX: "mix_failure",
  CONCAT_FINAL_OUTPUT: "concat_final_output_failure",
} as const;

export type CoreMediaFailureCodeType = (typeof CoreMediaFailureCode)[keyof typeof CoreMediaFailureCode];

export class CoreMediaError extends Error {
  readonly code: CoreMediaFailureCodeType;

  constructor(message: string, code: CoreMediaFailureCodeType, options?: { cause?: unknown }) {
    super(message);
    this.name = "CoreMediaError";
    this.code = code;
    if (options?.cause !== undefined) {
      (this as Error & { cause?: unknown }).cause = options.cause;
    }
  }
}

export function coreFailureCodeFromUnknown(err: unknown): CoreMediaFailureCodeType {
  if (err instanceof CoreMediaError) return err.code;
  const msg = err instanceof Error ? err.message.toLowerCase() : String(err).toLowerCase();
  if (msg.includes("mixed_audio") || msg.includes("mix_scene") || msg.includes("mix_failure")) {
    return CoreMediaFailureCode.MIX;
  }
  if (
    msg.includes("concat_preflight") ||
    msg.includes("concat_graph") ||
    msg.includes("episode_concat") ||
    msg.includes("xfade")
  ) {
    return CoreMediaFailureCode.CONCAT_FINAL_OUTPUT;
  }
  if (msg.includes("final_output") || msg.includes("final validation")) {
    return CoreMediaFailureCode.CONCAT_FINAL_OUTPUT;
  }
  if (msg.includes("soundtrack") || msg.includes("ambient") || msg.includes("cue")) {
    return CoreMediaFailureCode.CONFIGURATION;
  }
  return CoreMediaFailureCode.RENDER;
}
