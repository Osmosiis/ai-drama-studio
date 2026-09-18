import { access, readFile } from "node:fs/promises";
import { resolve } from "node:path";

export type SubtitleValidationInput = {
  outputRoot: string;
  sceneId: string;
  uri: string;
  metadata: Record<string, unknown>;
};

export type SubtitleValidationResult = {
  ok: boolean;
  checks: Record<string, unknown>;
  failureReason?: string;
};

function parseAssetUri(uri: string): string | null {
  if (!uri.startsWith("asset:///")) return null;
  return uri.slice("asset:///".length);
}

export async function validateGeneratedSubtitle(
  input: SubtitleValidationInput,
): Promise<SubtitleValidationResult> {
  const checks: Record<string, unknown> = {};
  const rel = parseAssetUri(input.uri);
  if (!rel) return { ok: false, checks: { uriFormat: false }, failureReason: "Invalid subtitle uri" };
  const abs = resolve(input.outputRoot, rel);
  try {
    await access(abs);
    checks.pathExists = true;
  } catch {
    return { ok: false, checks: { pathExists: false }, failureReason: "Subtitle file missing" };
  }
  const raw = await readFile(abs, "utf8");
  checks.webvttHeader = raw.startsWith("WEBVTT");
  checks.hasCue = /-->/m.test(raw);
  checks.nonBlank = raw.replace(/\s+/g, "").length > 40;
  checks.sceneLinkage = input.metadata.sceneId === input.sceneId;
  checks.metadataComplete = [
    "sceneId",
    "generationSource",
    "generationModel",
    "generationAttempt",
    "promptVersion",
    "fallbackVariant",
    "format",
  ].every((k) => k in input.metadata);
  if (
    !checks.webvttHeader ||
    !checks.hasCue ||
    !checks.nonBlank ||
    !checks.sceneLinkage ||
    !checks.metadataComplete
  ) {
    return { ok: false, checks, failureReason: "Subtitle validation checks failed" };
  }
  return { ok: true, checks };
}
