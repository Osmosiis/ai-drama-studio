export enum PerformanceVideoFailureCode {
  PROVIDER_OFF = "PROVIDER_OFF",
  PROVIDER_STUB = "PROVIDER_STUB",
  PROVIDER_CONFIGURATION = "PROVIDER_CONFIGURATION",
  PROVIDER_UNSUPPORTED = "PROVIDER_UNSUPPORTED",
  PROVIDER_REQUEST = "PROVIDER_REQUEST",
  PROVIDER_RESPONSE = "PROVIDER_RESPONSE",
  OUTPUT_VALIDATION = "OUTPUT_VALIDATION",
}

export class PerformanceVideoError extends Error {
  constructor(
    message: string,
    readonly code: PerformanceVideoFailureCode,
  ) {
    super(message);
    this.name = "PerformanceVideoError";
  }
}
