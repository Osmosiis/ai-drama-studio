import { assetRootAbsolutePath, isPaidProviderGenerationEnabled, serverEnv } from "../config/env.js";
import { stableHash } from "../lib/cache-key.js";
import {
  fetchOpenAiVideoJobStatus,
  generateOpenAiPerformanceVideoFile,
} from "./openai-video-generation.js";
import {
  normalizeVideoJobStatus,
  normalizeVideoProviderError,
  validateVideoRequestCapabilities,
  VIDEO_GENERATION_CAPABILITY,
  VideoProviderError,
  type VideoGenerationOutcome,
  type VideoGenerationProvider,
  type VideoGenerationRequest,
  type VideoJobPollResult,
  type VideoProviderMetadata,
} from "../providers/video-generation.js";

export type OpenAiVideoAdapterConfig = {
  apiKey?: string;
  model?: string;
  apiUrl?: string | null;
  statusUrl?: string | null;
  pollIntervalMs?: number;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  sleepImpl?: (ms: number) => Promise<void>;
};

export class OpenAiVideoGenerationAdapter implements VideoGenerationProvider {
  readonly metadata: VideoProviderMetadata;
  private readonly apiKey: string | undefined;
  private readonly apiUrl: string | null | undefined;
  private readonly statusUrl: string | null | undefined;
  private readonly pollIntervalMs: number;
  private readonly timeoutMs: number;
  private readonly fetchImpl?: typeof fetch;
  private readonly sleepImpl?: (ms: number) => Promise<void>;

  constructor(config: OpenAiVideoAdapterConfig = {}) {
    this.apiKey = config.apiKey ?? serverEnv.OPENAI_API_KEY;
    this.apiUrl = config.apiUrl !== undefined ? config.apiUrl : serverEnv.OPENAI_VIDEO_API_URL;
    this.statusUrl =
      config.statusUrl !== undefined ? config.statusUrl : serverEnv.OPENAI_VIDEO_STATUS_API_URL;
    this.pollIntervalMs = config.pollIntervalMs ?? serverEnv.OPENAI_VIDEO_POLL_INTERVAL_MS;
    this.timeoutMs = config.timeoutMs ?? serverEnv.OPENAI_VIDEO_TIMEOUT_MS;
    this.fetchImpl = config.fetchImpl;
    this.sleepImpl = config.sleepImpl;

    const model = config.model?.trim() || serverEnv.OPENAI_VIDEO_MODEL?.trim() || "sora-2";
    this.metadata = {
      identity: {
        capability: VIDEO_GENERATION_CAPABILITY,
        provider: "openai",
        model,
        configurationFingerprint: stableHash({
          apiUrl: this.apiUrl ?? null,
          statusUrl: this.statusUrl ?? null,
          pollIntervalMs: this.pollIntervalMs,
          timeoutMs: this.timeoutMs,
        }),
      },
      supports: {
        textToVideo: true,
        imageToVideo: false,
        referenceImages: false,
        audioGeneration: false,
        seed: false,
        motionControls: false,
        asynchronousJobs: true,
        polling: true,
        webhooks: false,
      },
    };
  }

  validateConfiguration(): void {
    if (!isPaidProviderGenerationEnabled()) {
      throw new VideoProviderError(
        "Paid provider calls are disabled until a concrete test and spend limit are authorized",
        "configuration_error",
        { retryable: false, provider: "openai" },
      );
    }
    if (!this.apiKey?.trim()) {
      throw new VideoProviderError(
        "OPENAI_API_KEY required for PERFORMANCE_VIDEO_PROVIDER=openai",
        "configuration_error",
        {
          retryable: false,
          provider: "openai",
          providerCode: "PROVIDER_CONFIGURATION",
        },
      );
    }
  }

  async generate(request: VideoGenerationRequest): Promise<VideoGenerationOutcome> {
    this.validateConfiguration();
    const checked = validateVideoRequestCapabilities(this, request);
    try {
      const out = await generateOpenAiPerformanceVideoFile({
        projectId: checked.request.projectId,
        sceneId: checked.request.sceneId,
        attempt: checked.request.attempt,
        outputRoot: checked.request.outputRoot || assetRootAbsolutePath(),
        prompt: checked.request.prompt,
        model: this.metadata.identity.model,
        apiKey: this.apiKey!.trim(),
        apiUrl: this.apiUrl,
        statusUrl: this.statusUrl,
        pollIntervalMs: this.pollIntervalMs,
        timeoutMs: this.timeoutMs,
        fetchImpl: this.fetchImpl,
        sleepImpl: this.sleepImpl,
      });
      return {
        jobStatus: "succeeded",
        uri: out.uri,
        absolutePath: out.absolutePath,
        bytes: out.bytes,
        format: "mp4",
        provider: this.metadata.identity.provider,
        model: this.metadata.identity.model,
        configurationFingerprint: this.metadata.identity.configurationFingerprint,
        providerJobId: out.providerJobId,
        warnings: checked.warnings,
        provenance: {
          capability: VIDEO_GENERATION_CAPABILITY,
          actualProducer: this.metadata.identity.provider,
          variant: checked.request.variant,
        },
      };
    } catch (error) {
      throw normalizeVideoProviderError(error, "openai");
    }
  }

  async getJobStatus(providerJobId: string): Promise<VideoJobPollResult> {
    this.validateConfiguration();
    try {
      const status = await fetchOpenAiVideoJobStatus({
        providerJobId,
        apiKey: this.apiKey!.trim(),
        apiUrl: this.apiUrl,
        statusUrl: this.statusUrl,
        fetchImpl: this.fetchImpl,
      });
      return {
        provider: this.metadata.identity.provider,
        model: this.metadata.identity.model,
        providerJobId: status.providerJobId,
        jobStatus: status.hasOutput ? "succeeded" : normalizeVideoJobStatus(status.rawStatus),
        progress: status.progress,
        failureReason: status.failureReason,
      };
    } catch (error) {
      throw normalizeVideoProviderError(error, "openai");
    }
  }
}
