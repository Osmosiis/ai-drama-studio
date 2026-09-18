import { access, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { validateGeneratedRasterImage } from "./validate-generated-image.js";

export type MediaValidationInput = {
  outputRoot: string;
  sceneId: string;
  uri: string;
  metadata: Record<string, unknown>;
};

export type MediaValidationResult = {
  ok: boolean;
  checks: Record<string, unknown>;
  failureReason?: string;
};

function parseAssetUri(uri: string): string | null {
  if (!uri.startsWith("asset:///")) return null;
  return uri.slice("asset:///".length);
}

async function validateSvgAsset(input: MediaValidationInput): Promise<MediaValidationResult> {
  const checks: Record<string, unknown> = {};
  const rel = parseAssetUri(input.uri);
  if (!rel) {
    return { ok: false, checks: { uriFormat: "invalid" }, failureReason: "Invalid asset uri" };
  }

  const abs = resolve(input.outputRoot, rel);
  try {
    await access(abs);
    checks.pathExists = true;
  } catch {
    return { ok: false, checks: { pathExists: false }, failureReason: "Asset file not found" };
  }

  const format = input.metadata.format;
  if (format !== "svg") {
    return {
      ok: false,
      checks: { ...checks, formatSupported: false, format },
      failureReason: "Unsupported format",
    };
  }
  checks.formatSupported = true;

  const width = typeof input.metadata.width === "number" ? input.metadata.width : 0;
  const height = typeof input.metadata.height === "number" ? input.metadata.height : 0;
  if (width < 360 || height < 640) {
    return {
      ok: false,
      checks: { ...checks, dimensionsUsable: false, width, height },
      failureReason: "Dimensions too small",
    };
  }
  checks.dimensionsUsable = true;
  checks.aspectRatio = Number((width / height).toFixed(4));
  checks.aspectVertical = height > width;

  const raw = await readFile(abs, "utf8");
  if (!raw.includes("<svg")) {
    return { ok: false, checks: { ...checks, readableSvg: false }, failureReason: "Corrupt asset" };
  }
  if (raw.replace(/\s+/g, "").length < 80) {
    return { ok: false, checks: { ...checks, nonBlank: false }, failureReason: "Blank asset" };
  }
  checks.readableSvg = true;
  checks.nonBlank = true;
  checks.sceneLinkage = typeof input.metadata.sceneId === "string" && input.metadata.sceneId === input.sceneId;
  checks.metadataComplete = [
    "sceneId",
    "promptVersion",
    "fallbackVariant",
    "generationSource",
    "generationModel",
    "generationAttempt",
    "status",
  ].every((k) => k in input.metadata);

  if (!checks.sceneLinkage || !checks.metadataComplete || !checks.aspectVertical) {
    return {
      ok: false,
      checks,
      failureReason: "Metadata/linkage/format validation failed",
    };
  }

  return { ok: true, checks };
}

export async function validateGeneratedMedia(
  input: MediaValidationInput,
): Promise<MediaValidationResult> {
  const fmt = input.metadata.format;
  if (fmt === "png" || fmt === "webp") {
    return validateGeneratedRasterImage({
      outputRoot: input.outputRoot,
      sceneId: input.sceneId,
      uri: input.uri,
      metadata: input.metadata,
    });
  }
  if (fmt === "svg") {
    return validateSvgAsset(input);
  }
  return {
    ok: false,
    checks: { formatSupported: false, format: fmt },
    failureReason: "Unsupported format",
  };
}
