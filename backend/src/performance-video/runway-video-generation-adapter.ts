import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { basename, extname, relative, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { assetRootAbsolutePath, isPaidProviderGenerationEnabled, serverEnv } from "../config/env.js";
import { stableHash } from "../lib/cache-key.js";
import {
  normalizeVideoProviderError,
  normalizeVideoJobStatus,
  validateVideoRequestCapabilities,
  VIDEO_GENERATION_CAPABILITY,
  VideoProviderError,
  type VideoGenerationOutcome,
  type VideoGenerationProvider,
  type VideoGenerationRequest,
  type VideoJobPollResult,
  type VideoProviderMetadata,
} from "../providers/video-generation.js";

type FetchLike = typeof fetch;
type RunwayTask = {
  id?: string;
  status?: string;
  output?: unknown;
  progress?: number;
  failure?: string;
  error?: { message?: string; code?: string };
  estimatedCost?: { credits?: number };
};

const API_BASE = "https://api.dev.runwayml.com";
const RUNWAY_VERSION = "2024-11-06";

function runwayRatio(value?: string): string {
  if (value === "9:16" || value === "720:1280") return "720:1280";
  if (value === "1:1" || value === "960:960") return "960:960";
  return "1280:720";
}

function imageMimeType(path: string): string {
  const ext = extname(path).toLowerCase();
  if (ext === ".png") return "image/png";
  if (ext === ".jpg" || ext === ".jpeg") return "image/jpeg";
  if (ext === ".webp") return "image/webp";
  throw new VideoProviderError(
    `Runway reference image type is not supported: ${basename(path)}`,
    "invalid_reference",
    { provider: "runway", retryable: false },
  );
}

function outputUrl(output: unknown): string | null {
  if (typeof output === "string") return output;
  if (Array.isArray(output)) {
    return output.find((item): item is string => typeof item === "string") ?? null;
  }
  if (output && typeof output === "object") {
    const obj = output as Record<string, unknown>;
    for (const key of ["url", "video", "uri"]) {
      const value = obj[key];
      if (typeof value === "string") return value;
      if (value && typeof value === "object") {
        const nested = (value as Record<string, unknown>).url;
        if (typeof nested === "string") return nested;
      }
    }
  }
  return null;
}

export class RunwayVideoGenerationAdapter implements VideoGenerationProvider {
  readonly metadata: VideoProviderMetadata;
  private readonly apiKey: string | undefined;
  private readonly model: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: FetchLike;
  private readonly sleepImpl: (ms: number) => Promise<void>;

  constructor(
    config: {
      apiKey?: string;
      model?: string;
      timeoutMs?: number;
      fetchImpl?: FetchLike;
      sleepImpl?: (ms: number) => Promise<void>;
    } = {},
  ) {
    this.apiKey = config.apiKey ?? serverEnv.RUNWAY_API_KEY;
    this.model = config.model?.trim() || serverEnv.RUNWAY_MODEL;
    this.timeoutMs = config.timeoutMs ?? 10 * 60_000;
    this.fetchImpl = config.fetchImpl ?? fetch;
    this.sleepImpl = config.sleepImpl ?? ((ms) => new Promise((resolveSleep) => setTimeout(resolveSleep, ms)));
    this.metadata = {
      identity: {
        capability: VIDEO_GENERATION_CAPABILITY,
        provider: "runway",
        model: this.model,
        configurationFingerprint: stableHash({ endpoint: API_BASE, model: this.model, version: RUNWAY_VERSION }),
      },
      supports: {
        textToVideo: true,
        imageToVideo: true,
        referenceImages: true,
        aspectRatios: ["9:16", "16:9", "1:1"],
        durationRangeSec: { min: 2, max: 10 },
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
        { retryable: false, provider: "runway" },
      );
    }
    if (!this.apiKey?.trim()) {
      throw new VideoProviderError("RUNWAY_API_KEY is required for Runway video generation", "configuration_error", {
        retryable: false,
        provider: "runway",
      });
    }
  }

  private async request(path: string, init: RequestInit = {}): Promise<Response> {
    const response = await this.fetchImpl(`${API_BASE}${path}`, {
      ...init,
      headers: {
        Authorization: `Bearer ${this.apiKey!.trim()}`,
        "X-Runway-Version": RUNWAY_VERSION,
        "Content-Type": "application/json",
        ...init.headers,
      },
    }).catch((cause) => {
      throw normalizeVideoProviderError(cause, "runway");
    });
    if (!response.ok) {
      const details = (await response.text()).slice(0, 500);
      throw normalizeVideoProviderError(new Error(`Runway request failed: ${response.status} ${details}`), "runway");
    }
    return response;
  }

  private async imageDataUri(path: string): Promise<string> {
    const bytes = await readFile(path);
    if (bytes.byteLength > 3_800_000) {
      throw new VideoProviderError("Runway image-to-video inputs must be smaller than 3.8 MB", "invalid_reference", {
        provider: "runway",
        retryable: false,
      });
    }
    const mime = imageMimeType(path);
    if (
      (mime === "image/png" && !(bytes[0] === 0x89 && bytes.subarray(1, 4).toString() === "PNG")) ||
      (mime === "image/jpeg" && !(bytes[0] === 0xff && bytes[1] === 0xd8)) ||
      (mime === "image/webp" && !(bytes.subarray(0, 4).toString() === "RIFF" && bytes.subarray(8, 12).toString() === "WEBP"))
    ) {
      throw new VideoProviderError("Runway reference image content does not match its file extension", "invalid_reference", {
        provider: "runway",
        retryable: false,
      });
    }
    return `data:${mime};base64,${bytes.toString("base64")}`;
  }

  private async fetchTask(id: string): Promise<RunwayTask> {
    return (await (await this.request(`/v1/tasks/${encodeURIComponent(id)}`)).json()) as RunwayTask;
  }

  async generate(request: VideoGenerationRequest): Promise<VideoGenerationOutcome> {
    this.validateConfiguration();
    try {
      return await this.submitAndCollect(request);
    } catch (cause) {
      const error = normalizeVideoProviderError(cause, "runway");
      // A retry submits a new billable task. Only a rate-limit rejection is known not to have created one.
      if (error.code === "rate_limit") throw error;
      throw new VideoProviderError(error.message, error.code, {
        provider: "runway",
        providerCode: error.providerCode,
        retryable: false,
      });
    }
  }

  private async submitAndCollect(request: VideoGenerationRequest): Promise<VideoGenerationOutcome> {
    const checked = validateVideoRequestCapabilities(this, request);
    const duration = Math.round(checked.request.targetDurationSec ?? 5);
    if (duration < 2 || duration > 10) {
      throw new VideoProviderError("Runway supports clips from 2 to 10 seconds", "unsupported_duration", {
        provider: "runway",
        retryable: false,
      });
    }
    const ratio = runwayRatio(checked.request.aspectRatio);
    const image =
      checked.request.sourceImageAssets?.[0]?.absolutePath ??
      checked.request.referenceImageAssets?.[0]?.absolutePath;
    const useImage = Boolean(image);
    if (checked.request.requireImageToVideo && !image) {
      throw new VideoProviderError("Runway image-to-video requires a resolved source image", "invalid_reference", {
        provider: "runway",
        retryable: false,
      });
    }
    const body: Record<string, unknown> = {
      model: this.model,
      promptText: checked.request.prompt.slice(0, 1000),
      ratio,
      duration,
      outputFormat: "mp4",
    };
    if (useImage) {
      body.promptImage = await this.imageDataUri(image!);
    }
    const resume = checked.request.resumeProviderJobId;
    const started = resume
      ? await this.fetchTask(resume)
      : ((await (
          await this.request(useImage ? "/v1/image_to_video" : "/v1/text_to_video", {
            method: "POST",
            body: JSON.stringify(body),
          })
        ).json()) as RunwayTask);
    if (!started.id) {
      throw new VideoProviderError("Runway did not return a task id", "non_retryable_generation_failure", {
        provider: "runway",
        retryable: false,
      });
    }

    if (!resume) await checked.request.onJobSubmitted?.(started.id);

    const deadline = Date.now() + this.timeoutMs;
    let task: RunwayTask = started;
    while (Date.now() < deadline) {
      const status = normalizeVideoJobStatus(task.status);
      if (status === "succeeded") break;
      if (status === "failed" || status === "cancelled") {
        throw new VideoProviderError(
          task.failure ?? task.error?.message ?? `Runway task ${task.id} ended with status ${task.status ?? "unknown"}`,
          "provider_job_failure",
          { provider: "runway", providerCode: task.error?.code, retryable: false },
        );
      }
      await this.sleepImpl(5000);
      task = await this.fetchTask(started.id);
    }
    if (normalizeVideoJobStatus(task.status) !== "succeeded") {
      throw new VideoProviderError(`Runway task ${started.id} timed out`, "timeout", {
        provider: "runway",
        retryable: true,
      });
    }
    const url = outputUrl(task.output);
    if (!url || !url.startsWith("https://")) {
      throw new VideoProviderError("Runway completed without a secure video output URL", "non_retryable_generation_failure", {
        provider: "runway",
        retryable: false,
      });
    }
    const download = await this.fetchImpl(url).catch((cause) => {
      throw normalizeVideoProviderError(cause, "runway");
    });
    if (!download.ok) {
      throw new VideoProviderError(`Runway output download failed: ${download.status}`, "provider_unavailable", {
        provider: "runway",
        retryable: true,
      });
    }
    const bytes = Buffer.from(await download.arrayBuffer());
    if (!bytes.length) {
      throw new VideoProviderError("Runway returned an empty video file", "non_retryable_generation_failure", {
        provider: "runway",
        retryable: false,
      });
    }
    const outputRoot = checked.request.outputRoot || assetRootAbsolutePath();
    const dir = resolve(outputRoot, checked.request.projectId, "scene-performance");
    await mkdir(dir, { recursive: true });
    const filename = `${checked.request.sceneId}-${randomUUID()}.mp4`;
    const absolutePath = resolve(dir, filename);
    await writeFile(absolutePath, bytes);
    const file = await stat(absolutePath);
    return {
      jobStatus: "succeeded",
      uri: `asset:///${relative(resolve(outputRoot), absolutePath).replace(/\\/g, "/")}`,
      absolutePath,
      bytes: file.size,
      format: "mp4",
      durationSec: duration,
      provider: "runway",
      model: this.model,
      configurationFingerprint: this.metadata.identity.configurationFingerprint,
      providerJobId: started.id,
      warnings: checked.warnings,
      outputMetadata: started.estimatedCost ? { estimatedCost: started.estimatedCost } : undefined,
      provenance: {
        capability: VIDEO_GENERATION_CAPABILITY,
        actualProducer: "runway",
        variant: checked.request.variant,
        route: useImage ? "image_to_video" : "text_to_video",
      },
    };
  }

  async getJobStatus(providerJobId: string): Promise<VideoJobPollResult> {
    this.validateConfiguration();
    const task = await this.fetchTask(providerJobId);
    const status = normalizeVideoJobStatus(task.status);
    return {
      provider: "runway",
      model: this.model,
      providerJobId,
      jobStatus: status,
      progress: typeof task.progress === "number" ? task.progress : undefined,
      outputMetadata: task.estimatedCost ? { estimatedCost: task.estimatedCost } : undefined,
      failureReason: task.failure ?? task.error?.message,
    };
  }
}
