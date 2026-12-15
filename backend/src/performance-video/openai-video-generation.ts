import { mkdir, writeFile } from "node:fs/promises";
import { dirname, relative, resolve } from "node:path";
import { PerformanceVideoError, PerformanceVideoFailureCode } from "./performance-video-errors.js";

export type OpenAiVideoGenInput = {
  projectId: string;
  sceneId: string;
  attempt: number;
  outputRoot: string;
  prompt: string;
  model: string;
  apiKey: string;
  apiUrl?: string | null;
  statusUrl?: string | null;
  pollIntervalMs: number;
  timeoutMs: number;
  fetchImpl?: typeof fetch;
  sleepImpl?: (ms: number) => Promise<void>;
};

export type OpenAiVideoGenResult = {
  uri: string;
  absolutePath: string;
  bytes: number;
  generationModel: string;
  providerJobId?: string;
  jobStatus?: "submitted" | "processing" | "succeeded" | "failed" | "cancelled";
};

export type OpenAiVideoStatusResult = {
  providerJobId: string;
  rawStatus: string | null;
  progress?: number;
  hasOutput: boolean;
  failureReason?: string;
};

type VideoPayload = Record<string, unknown>;

function asObj(v: unknown): Record<string, unknown> | null {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}

function urlFromPayload(payload: VideoPayload): string | null {
  const direct = [
    payload.url,
    payload.video_url,
    payload.output_video_url,
  ];
  for (const d of direct) {
    if (typeof d === "string" && d.trim()) return d.trim();
  }
  const data0 = Array.isArray(payload.data) ? asObj(payload.data[0]) : null;
  if (data0 && typeof data0.url === "string" && data0.url.trim()) return data0.url.trim();
  const out0 = Array.isArray(payload.output) ? asObj(payload.output[0]) : null;
  if (out0 && typeof out0.url === "string" && out0.url.trim()) return out0.url.trim();
  const result = asObj(payload.result);
  if (result && typeof result.url === "string" && result.url.trim()) return result.url.trim();
  return null;
}

function b64FromPayload(payload: VideoPayload): string | null {
  const direct = [payload.b64_json, payload.video_b64];
  for (const d of direct) {
    if (typeof d === "string" && d.trim()) return d.trim();
  }
  const data0 = Array.isArray(payload.data) ? asObj(payload.data[0]) : null;
  if (data0 && typeof data0.b64_json === "string" && data0.b64_json.trim()) return data0.b64_json.trim();
  return null;
}

function statusFromPayload(payload: VideoPayload): string | null {
  const s = payload.status;
  return typeof s === "string" ? s.toLowerCase() : null;
}

function detectUnsupported(status: number, body: string): PerformanceVideoError | null {
  const b = body.toLowerCase();
  if (status === 404 || status === 405) {
    return new PerformanceVideoError(
      `openai_video_endpoint_unsupported:${status}:${body.slice(0, 240)}`,
      PerformanceVideoFailureCode.PROVIDER_UNSUPPORTED,
    );
  }
  if (b.includes("not found") || b.includes("unsupported") || b.includes("unknown model")) {
    return new PerformanceVideoError(
      `openai_video_capability_unsupported:${status}:${body.slice(0, 240)}`,
      PerformanceVideoFailureCode.PROVIDER_UNSUPPORTED,
    );
  }
  return null;
}

async function fetchVideoBytes(url: string, fetchImpl: typeof fetch): Promise<Buffer> {
  const res = await fetchImpl(url);
  if (!res.ok) {
    throw new PerformanceVideoError(
      `openai_video_download_failed:${res.status}`,
      PerformanceVideoFailureCode.PROVIDER_REQUEST,
    );
  }
  return Buffer.from(await res.arrayBuffer());
}

export async function fetchOpenAiVideoJobStatus(input: {
  providerJobId: string;
  apiKey: string;
  apiUrl?: string | null;
  statusUrl?: string | null;
  fetchImpl?: typeof fetch;
}): Promise<OpenAiVideoStatusResult> {
  const fetchImpl = input.fetchImpl ?? fetch;
  const url = input.apiUrl?.trim() || "https://api.openai.com/v1/videos/generations";
  const statusBase = input.statusUrl?.trim() || url.replace(/\/generations\/?$/, "");
  const stRes = await fetchImpl(`${statusBase}/${input.providerJobId}`, {
    method: "GET",
    headers: {
      Authorization: `Bearer ${input.apiKey}`,
    },
  });
  const stText = await stRes.text();
  if (!stRes.ok) {
    const unsupported = detectUnsupported(stRes.status, stText);
    if (unsupported) throw unsupported;
    throw new PerformanceVideoError(
      `openai_video_status_failed:${stRes.status}:${stText.slice(0, 240)}`,
      PerformanceVideoFailureCode.PROVIDER_REQUEST,
    );
  }
  let stJson: VideoPayload;
  try {
    stJson = JSON.parse(stText) as VideoPayload;
  } catch {
    throw new PerformanceVideoError(
      `openai_video_status_invalid_json:${stText.slice(0, 180)}`,
      PerformanceVideoFailureCode.PROVIDER_RESPONSE,
    );
  }
  const hasOutput = Boolean(urlFromPayload(stJson) || b64FromPayload(stJson));
  const rawStatus = statusFromPayload(stJson);
  const progress = typeof stJson.progress === "number" ? stJson.progress : undefined;
  const errObj = asObj(stJson.error);
  const failureReason =
    typeof errObj?.message === "string"
      ? errObj.message
      : typeof stJson.failure_reason === "string"
        ? stJson.failure_reason
        : undefined;
  return {
    providerJobId: input.providerJobId,
    rawStatus,
    progress,
    hasOutput,
    failureReason,
  };
}

/**
 * Calls an OpenAI-compatible video generations endpoint when available.
 * Fails with a typed error when the API is missing, returns non-OK, or body is not video bytes.
 */
export async function generateOpenAiPerformanceVideoFile(
  input: OpenAiVideoGenInput,
): Promise<OpenAiVideoGenResult> {
  const fetchImpl = input.fetchImpl ?? fetch;
  const sleepImpl = input.sleepImpl ?? sleep;
  const url =
    input.apiUrl?.trim() ||
    "https://api.openai.com/v1/videos/generations";
  const res = await fetchImpl(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${input.apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model: input.model,
      prompt: input.prompt,
    }),
  });
  const rawText = await res.text();
  if (!res.ok) {
    const unsupported = detectUnsupported(res.status, rawText);
    if (unsupported) throw unsupported;
    throw new PerformanceVideoError(
      `openai_video_failed:${res.status}:${rawText.slice(0, 400)}`,
      PerformanceVideoFailureCode.PROVIDER_REQUEST,
    );
  }

  let json: VideoPayload;
  try {
    json = JSON.parse(rawText) as typeof json;
  } catch {
    throw new PerformanceVideoError(
      `openai_video_invalid_json:${rawText.slice(0, 200)}`,
      PerformanceVideoFailureCode.PROVIDER_RESPONSE,
    );
  }

  let buffer: Buffer;
  let providerJobId: string | undefined;

  const immediateUrl = urlFromPayload(json);
  const immediateB64 = b64FromPayload(json);
  if (immediateUrl) {
    buffer = await fetchVideoBytes(immediateUrl, fetchImpl);
  } else if (immediateB64) {
    buffer = Buffer.from(immediateB64, "base64");
  } else {
    const id = typeof json.id === "string" ? json.id : null;
    providerJobId = id ?? undefined;
    const status = statusFromPayload(json);
    const pending = status === "queued" || status === "in_progress" || status === "processing";
    if (!id || !pending) {
      throw new PerformanceVideoError(
        "openai_video_empty_response:no_url_or_b64_or_pending_job",
        PerformanceVideoFailureCode.PROVIDER_RESPONSE,
      );
    }
    const statusBase =
      input.statusUrl?.trim() || url.replace(/\/generations\/?$/, "");
    const startedAt = Date.now();
    // Poll provider job status until complete or timeout.
    for (;;) {
      if (Date.now() - startedAt > input.timeoutMs) {
        throw new PerformanceVideoError(
          `openai_video_timeout_after_ms:${input.timeoutMs}`,
          PerformanceVideoFailureCode.PROVIDER_REQUEST,
        );
      }
      await sleepImpl(input.pollIntervalMs);
      const stRes = await fetchImpl(`${statusBase}/${id}`, {
        method: "GET",
        headers: {
          Authorization: `Bearer ${input.apiKey}`,
        },
      });
      const stText = await stRes.text();
      if (!stRes.ok) {
        const unsupported = detectUnsupported(stRes.status, stText);
        if (unsupported) throw unsupported;
        throw new PerformanceVideoError(
          `openai_video_status_failed:${stRes.status}:${stText.slice(0, 240)}`,
          PerformanceVideoFailureCode.PROVIDER_REQUEST,
        );
      }
      let stJson: VideoPayload;
      try {
        stJson = JSON.parse(stText) as VideoPayload;
      } catch {
        throw new PerformanceVideoError(
          `openai_video_status_invalid_json:${stText.slice(0, 180)}`,
          PerformanceVideoFailureCode.PROVIDER_RESPONSE,
        );
      }
      const u = urlFromPayload(stJson);
      const b64 = b64FromPayload(stJson);
      if (u) {
        buffer = await fetchVideoBytes(u, fetchImpl);
        break;
      }
      if (b64) {
        buffer = Buffer.from(b64, "base64");
        break;
      }
      const s = statusFromPayload(stJson);
      if (s === "failed" || s === "cancelled" || s === "error") {
        throw new PerformanceVideoError(
          `openai_video_job_failed:${s}:${stText.slice(0, 220)}`,
          PerformanceVideoFailureCode.PROVIDER_RESPONSE,
        );
      }
    }
  }

  const dir = resolve(input.outputRoot, input.projectId, "scene-performance");
  await mkdir(dir, { recursive: true });
  const name = `${input.sceneId}-a${input.attempt}.mp4`;
  const abs = resolve(dir, name);
  await mkdir(dirname(abs), { recursive: true });
  await writeFile(abs, buffer);
  const rel = relative(resolve(input.outputRoot), abs).replace(/\\/g, "/");
  return {
    uri: `asset:///${rel}`,
    absolutePath: abs,
    bytes: buffer.byteLength,
    generationModel: input.model,
    providerJobId,
    jobStatus: "succeeded",
  };
}
