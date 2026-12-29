import { access, mkdir, readFile, writeFile } from "node:fs/promises";
import { basename, dirname, relative, resolve } from "node:path";
import { serverEnv } from "../config/env.js";
import { MediaFailureCode, MediaGenerationError } from "./media-generation-errors.js";
import { DEFAULT_CONDITIONED_IMAGE_MODEL } from "./scene-image-openai-route.js";

export type OpenAiSceneImageInput = {
  projectId: string;
  sceneId: string;
  prompt: string;
  outputRoot: string;
  attempt: number;
  variant: "primary" | "fallback";
  /** Phase 13.1 — default `generations` (DALL·E 3 text-only). */
  route?: "generations" | "edits";
  /** Required when route is `edits` — local PNG/JPEG paths (character_portrait files). */
  referenceImageAbsolutePaths?: string[];
  /** Effective model for this call (cache / metadata). */
  effectiveModel?: string;
};

export type OpenAiSceneImageResult = {
  uri: string;
  absolutePath: string;
  width: number;
  height: number;
  format: "png";
  bytes: number;
  generationSource: "openai";
  generationModel: string;
  /** Phase 13.1 */
  imageApiRoute: "generations" | "edits";
};

type ImagesResponse = {
  data?: Array<{ url?: string; b64_json?: string }>;
  error?: { message?: string };
};

function parseSizeDims(size: string): { w: number; h: number } {
  const m = /^(\d+)x(\d+)$/.exec(size.trim());
  if (!m) return { w: 1024, h: 1792 };
  return { w: Number(m[1]), h: Number(m[2]) };
}

function readPngDimensions(buf: Buffer): { w: number; h: number } | null {
  if (buf.length < 24 || buf[0] !== 0x89) return null;
  if (buf.toString("ascii", 1, 4) !== "PNG") return null;
  const w = buf.readUInt32BE(16);
  const h = buf.readUInt32BE(20);
  if (!Number.isFinite(w) || !Number.isFinite(h) || w < 1 || h < 1) return null;
  return { w, h };
}

/**
 * OpenAI Images API — text generations (DALL·E 3) or image-conditioned edits (GPT Image).
 */
export async function generateOpenAiSceneImage(input: OpenAiSceneImageInput): Promise<OpenAiSceneImageResult> {
  const route = input.route ?? "generations";
  if (route === "edits") {
    return generateOpenAiSceneImageEdits(input);
  }
  return generateOpenAiSceneImageGenerations(input);
}

async function generateOpenAiSceneImageGenerations(
  input: OpenAiSceneImageInput,
): Promise<OpenAiSceneImageResult> {
  const key = serverEnv.OPENAI_API_KEY;
  if (!key) {
    throw new MediaGenerationError(
      "OPENAI_API_KEY not configured",
      MediaFailureCode.PROVIDER_CONFIGURATION,
    );
  }

  const model =
    input.effectiveModel ?? (serverEnv.OPENAI_IMAGE_MODEL?.trim() || "dall-e-3");
  const size = "1024x1792";
  const { w, h } = parseSizeDims(size);

  const body = {
    model,
    prompt: input.prompt,
    n: 1,
    size,
    response_format: "url" as const,
    quality: "standard" as const,
  };

  const res = await fetch("https://api.openai.com/v1/images/generations", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${key}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });

  const rawText = await res.text();
  let json: ImagesResponse;
  try {
    json = JSON.parse(rawText) as ImagesResponse;
  } catch {
    throw new MediaGenerationError(
      `openai_images_failed:${res.status}:invalid_json:${rawText.slice(0, 200)}`,
      MediaFailureCode.PROVIDER_REQUEST,
    );
  }
  if (!res.ok) {
    const msg = json?.error?.message ?? rawText.slice(0, 500);
    throw new MediaGenerationError(
      `openai_images_failed:${res.status}:${msg}`,
      MediaFailureCode.PROVIDER_REQUEST,
    );
  }

  const url = json.data?.[0]?.url;
  const b64 = json.data?.[0]?.b64_json;
  let buffer: Buffer;

  if (url) {
    const imgRes = await fetch(url);
    if (!imgRes.ok) {
      throw new MediaGenerationError(
        `openai_image_download_failed:${imgRes.status}`,
        MediaFailureCode.PROVIDER_REQUEST,
      );
    }
    const ab = await imgRes.arrayBuffer();
    buffer = Buffer.from(ab);
  } else if (b64) {
    buffer = Buffer.from(b64, "base64");
  } else {
    throw new MediaGenerationError(
      "openai_images_empty_response",
      MediaFailureCode.PROVIDER_REQUEST,
    );
  }

  return finalizeWrittenPng({
    sceneInput: input,
    buffer,
    model,
    dimsFallback: { w, h },
    imageApiRoute: "generations",
  });
}

async function generateOpenAiSceneImageEdits(input: OpenAiSceneImageInput): Promise<OpenAiSceneImageResult> {
  const key = serverEnv.OPENAI_API_KEY;
  if (!key) {
    throw new MediaGenerationError(
      "OPENAI_API_KEY not configured",
      MediaFailureCode.PROVIDER_CONFIGURATION,
    );
  }

  const paths = input.referenceImageAbsolutePaths ?? [];
  if (paths.length === 0) {
    throw new MediaGenerationError(
      "openai_image_edits_requires_reference_images",
      MediaFailureCode.PROVIDER_CONFIGURATION,
    );
  }

  for (const p of paths) {
    try {
      await access(p);
    } catch {
      throw new MediaGenerationError(
        `openai_image_edits_missing_file:${p}`,
        MediaFailureCode.PROVIDER_CONFIGURATION,
      );
    }
  }

  const model =
    input.effectiveModel ?? (serverEnv.OPENAI_IMAGE_CONDITIONED_MODEL?.trim() || DEFAULT_CONDITIONED_IMAGE_MODEL);
  const size = serverEnv.OPENAI_IMAGE_EDITS_SIZE?.trim() || "1024x1536";

  const form = new FormData();
  form.append("model", model);
  form.append("prompt", buildConditionedEditPrompt(input.prompt));
  form.append("size", size);
  // Pinned so that the API's "auto" setting cannot pick a more expensive tier.
  form.append("quality", serverEnv.OPENAI_IMAGE_EDITS_QUALITY ?? "medium");

  let i = 0;
  for (const abs of paths) {
    const buf = await readFile(abs);
    const mime = abs.toLowerCase().endsWith(".jpg") || abs.toLowerCase().endsWith(".jpeg")
      ? "image/jpeg"
      : abs.toLowerCase().endsWith(".webp")
        ? "image/webp"
        : "image/png";
    const blob = new Blob([buf], { type: mime });
    form.append("image[]", blob, basename(abs) || `ref-${i}.png`);
    i += 1;
  }

  const res = await fetch("https://api.openai.com/v1/images/edits", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${key}`,
    },
    body: form,
  });

  const rawText = await res.text();
  let json: ImagesResponse;
  try {
    json = JSON.parse(rawText) as ImagesResponse;
  } catch {
    throw new MediaGenerationError(
      `openai_image_edits_failed:${res.status}:invalid_json:${rawText.slice(0, 200)}`,
      MediaFailureCode.PROVIDER_REQUEST,
    );
  }
  if (!res.ok) {
    const msg = json?.error?.message ?? rawText.slice(0, 500);
    throw new MediaGenerationError(
      `openai_image_edits_failed:${res.status}:${msg}`,
      MediaFailureCode.PROVIDER_REQUEST,
    );
  }

  const b64 = json.data?.[0]?.b64_json;
  const url = json.data?.[0]?.url;
  let buffer: Buffer;
  if (b64) {
    buffer = Buffer.from(b64, "base64");
  } else if (url) {
    const imgRes = await fetch(url);
    if (!imgRes.ok) {
      throw new MediaGenerationError(
        `openai_image_edits_download_failed:${imgRes.status}`,
        MediaFailureCode.PROVIDER_REQUEST,
      );
    }
    buffer = Buffer.from(await imgRes.arrayBuffer());
  } else {
    throw new MediaGenerationError(
      "openai_image_edits_empty_response",
      MediaFailureCode.PROVIDER_REQUEST,
    );
  }

  const { w, h } = parseSizeDims(size);
  return finalizeWrittenPng({
    sceneInput: input,
    buffer,
    model,
    dimsFallback: { w, h },
    imageApiRoute: "edits",
  });
}

function buildConditionedEditPrompt(base: string): string {
  return [
    "Generate one vertical cinematic drama still suitable for episodic streaming (9:16 framing).",
    "The attached reference image(s) are canonical identity anchors for recurring characters.",
    "Match facial structure, skin tone, hair, age presentation, and wardrobe silhouette to the references for each named character. Do not swap identities.",
    "Photoreal or premium streaming drama look. No on-image text, captions, or watermarks.",
    "",
    base,
  ].join("\n");
}

async function finalizeWrittenPng(args: {
  sceneInput: OpenAiSceneImageInput;
  buffer: Buffer;
  model: string;
  dimsFallback: { w: number; h: number };
  imageApiRoute: "generations" | "edits";
}): Promise<OpenAiSceneImageResult> {
  const { sceneInput, buffer, model, dimsFallback, imageApiRoute } = args;
  const dir = resolve(sceneInput.outputRoot, sceneInput.projectId, "scene-stills");
  await mkdir(dir, { recursive: true });
  const name = `${sceneInput.sceneId}-a${sceneInput.attempt}-${sceneInput.variant}.png`;
  const abs = resolve(dir, name);
  await mkdir(dirname(abs), { recursive: true });
  await writeFile(abs, buffer);

  const dims = readPngDimensions(buffer) ?? dimsFallback;
  const rel = relative(resolve(sceneInput.outputRoot), abs).replace(/\\/g, "/");
  const uri = `asset:///${rel}`;

  return {
    uri,
    absolutePath: abs,
    width: dims.w,
    height: dims.h,
    format: "png",
    bytes: buffer.byteLength,
    generationSource: "openai",
    generationModel: model,
    imageApiRoute,
  };
}
