import { access, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { serverEnv } from "../config/env.js";
import { loadConfig } from "../lib/config.js";

export type RasterValidationInput = {
  outputRoot: string;
  sceneId: string;
  uri: string;
  metadata: Record<string, unknown>;
};

export type RasterValidationResult = {
  ok: boolean;
  checks: Record<string, unknown>;
  failureReason?: string;
};

function parseAssetUri(uri: string): string | null {
  if (!uri.startsWith("asset:///")) return null;
  return uri.slice("asset:///".length);
}

function readPngDimensions(buf: Buffer): { w: number; h: number } | null {
  if (buf.length < 24 || buf[0] !== 0x89) return null;
  if (buf.toString("ascii", 1, 4) !== "PNG") return null;
  const w = buf.readUInt32BE(16);
  const h = buf.readUInt32BE(20);
  if (!Number.isFinite(w) || !Number.isFinite(h) || w < 1 || h < 1) return null;
  return { w, h };
}

/** Rough non-blank: byte entropy in body — rejects tiny or uniform files. */
function isLikelyNonBlank(buf: Buffer): boolean {
  if (buf.length < 4000) return false;
  const start = Math.min(buf.length - 1, 500);
  const slice = buf.subarray(start, Math.min(buf.length, start + 8000));
  const counts = new Map<number, number>();
  for (let i = 0; i < slice.length; i++) {
    const b = slice[i]!;
    counts.set(b, (counts.get(b) ?? 0) + 1);
  }
  let max = 0;
  for (const v of counts.values()) max = Math.max(max, v);
  const ratio = max / slice.length;
  return ratio < 0.35;
}

export async function validateGeneratedRasterImage(
  input: RasterValidationInput,
): Promise<RasterValidationResult> {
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

  const fmt = input.metadata.format;
  if (fmt !== "png" && fmt !== "webp") {
    return {
      ok: false,
      checks: { ...checks, formatSupported: false, format: fmt },
      failureReason: "Unsupported raster format",
    };
  }
  checks.formatSupported = true;

  const buf = await readFile(abs);
  checks.byteLength = buf.length;

  if (fmt === "png") {
    const dims = readPngDimensions(buf);
    if (!dims) {
      return {
        ok: false,
        checks: { ...checks, readablePng: false },
        failureReason: "Corrupt or non-PNG file",
      };
    }
    checks.readablePng = true;
    checks.width = dims.w;
    checks.height = dims.h;
    const cfg = loadConfig();
    const minW = 360;
    const minH = 640;
    if (dims.w < minW || dims.h < minH) {
      return {
        ok: false,
        checks: { ...checks, dimensionsUsable: false },
        failureReason: "Dimensions too small",
      };
    }
    checks.dimensionsUsable = true;
    checks.aspectRatio = Number((dims.w / dims.h).toFixed(4));
    checks.aspectVertical = cfg.validation.requireVerticalAspect ? dims.h > dims.w : true;
    if (cfg.validation.requireVerticalAspect && dims.h <= dims.w) {
      return {
        ok: false,
        checks,
        failureReason: "Expected vertical aspect for drama still",
      };
    }
    checks.nonBlank = isLikelyNonBlank(buf);
    if (!checks.nonBlank) {
      return {
        ok: false,
        checks,
        failureReason: "Blank or near-uniform image",
      };
    }
  } else {
    // WebP: minimal checks — magic RIFF....WEBP
    if (buf.length < 12 || buf.toString("ascii", 0, 4) !== "RIFF" || buf.toString("ascii", 8, 12) !== "WEBP") {
      return {
        ok: false,
        checks: { ...checks, readableWebp: false },
        failureReason: "Corrupt or non-WebP file",
      };
    }
    checks.readableWebp = true;
    checks.dimensionsUsable = true;
    checks.nonBlank = buf.length > 4000;
    if (!checks.nonBlank) {
      return {
        ok: false,
        checks,
        failureReason: "Blank or tiny WebP",
      };
    }
  }

  checks.sceneLinkage =
    typeof input.metadata.sceneId === "string" && input.metadata.sceneId === input.sceneId;
  checks.metadataComplete = [
    "sceneId",
    "promptVersion",
    "fallbackVariant",
    "generationSource",
    "generationModel",
    "generationAttempt",
    "status",
  ].every((k) => k in input.metadata);

  if (!checks.sceneLinkage || !checks.metadataComplete) {
    return {
      ok: false,
      checks,
      failureReason: "Metadata/linkage validation failed",
    };
  }

  const genSrc = input.metadata.generationSource;
  if (genSrc === "openai") {
    checks.continuityFingerprintPresent =
      typeof input.metadata.characterReferenceFingerprint === "string" &&
      (input.metadata.characterReferenceFingerprint as string).length > 0;
    if (!checks.continuityFingerprintPresent) {
      return {
        ok: false,
        checks,
        failureReason: "OpenAI still missing characterReferenceFingerprint (Phase 13 continuity traceability)",
      };
    }
    const gaps = input.metadata.characterConsistencyStatus === "reference_gaps";
    checks.characterReferenceCoverageOk = !gaps;
    if (gaps && serverEnv.CHARACTER_CONSISTENCY_ENFORCE_COVERAGE) {
      return {
        ok: false,
        checks,
        failureReason: "Character portrait reference coverage incomplete (CHARACTER_CONSISTENCY_ENFORCE_COVERAGE)",
      };
    }
  }

  return { ok: true, checks };
}
