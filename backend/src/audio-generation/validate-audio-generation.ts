import { access } from "node:fs/promises";
import { resolve } from "node:path";
import { runFfprobe, runFfmpeg } from "../assembly/ffmpeg-runner.js";

export type AudioValidationInput = {
  outputRoot: string;
  sceneId: string;
  uri: string;
  metadata: Record<string, unknown>;
};

export type AudioValidationResult = {
  ok: boolean;
  checks: Record<string, unknown>;
  failureReason?: string;
};

function parseAssetUri(uri: string): string | null {
  if (!uri.startsWith("asset:///")) return null;
  return uri.slice("asset:///".length);
}

export async function validateGeneratedAudio(
  input: AudioValidationInput,
): Promise<AudioValidationResult> {
  const checks: Record<string, unknown> = {};
  const rel = parseAssetUri(input.uri);
  if (!rel) return { ok: false, checks: { uriFormat: false }, failureReason: "Invalid asset uri" };
  const abs = resolve(input.outputRoot, rel);
  try {
    await access(abs);
    checks.pathExists = true;
  } catch {
    return { ok: false, checks: { pathExists: false }, failureReason: "Audio asset missing" };
  }

  const format = input.metadata.format;
  if (format !== "wav") {
    return { ok: false, checks: { ...checks, formatSupported: false }, failureReason: "Unsupported format" };
  }
  checks.formatSupported = true;

  const probe = await runFfprobe(abs);
  if (!probe) return { ok: false, checks: { ...checks, parseable: false }, failureReason: "Corrupt audio waveform" };
  const a = probe.streams.find((s) => s.codec_type === "audio");
  const dur = Number(probe.format.duration ?? a?.duration ?? "0");
  checks.parseable = true;
  checks.sceneLinkage = input.metadata.sceneId === input.sceneId;
  checks.durationReasonable = Number.isFinite(dur) && dur > 0 && dur <= 240;
  checks.hasNarration =
    typeof input.metadata.narrationChars === "number" && input.metadata.narrationChars > 0;
  checks.hasDialogue =
    typeof input.metadata.dialogueCount === "number" && input.metadata.dialogueCount >= 0;
  const silence = await runFfmpeg([
    "-i",
    abs,
    "-af",
    "silencedetect=noise=-40dB:d=0.8",
    "-f",
    "null",
    "-",
  ]);
  const silentHits = (silence.stderr.match(/silence_duration/g) ?? []).length;
  checks.notMostlySilent = silentHits <= 6;

  const requiredMeta = [
    "sceneId",
    "generationSource",
    "generationModel",
    "generationAttempt",
    "promptVersion",
    "fallbackVariant",
    "narrationChars",
    "dialogueCount",
  ];
  checks.metadataComplete = requiredMeta.every((k) => k in input.metadata);

  if (
    !checks.sceneLinkage ||
    !checks.durationReasonable ||
    !checks.hasNarration ||
    !checks.hasDialogue ||
    !checks.notMostlySilent ||
    !checks.metadataComplete
  ) {
    return { ok: false, checks, failureReason: "Audio validation checks failed" };
  }

  return { ok: true, checks };
}
