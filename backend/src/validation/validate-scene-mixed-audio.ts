import { resolve } from "node:path";
import type { Asset } from "@prisma/client";
import { assetRootAbsolutePath } from "../config/env.js";
import { validateMixedAudio } from "../assembly/validate-mixed-audio.js";

function asObj(v: unknown): Record<string, unknown> | null {
  return v && typeof v === "object" && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : null;
}

function assetRelPath(uri: string): string | null {
  if (!uri.startsWith("asset:///")) return null;
  return uri.slice("asset:///".length);
}

/**
 * When SceneActiveAsset points at scene_mixed_audio, verify file on disk and ffprobe checks.
 * Missing pointer is OK (scene not yet assembled or legacy runs).
 */
export async function validateActiveSceneMixedAudioAsset(
  asset: Asset | null,
): Promise<{ name: "scene_mixed_audio_asset_valid"; pass: boolean; detail: string }> {
  if (!asset) {
    return {
      name: "scene_mixed_audio_asset_valid",
      pass: true,
      detail: "no active scene_mixed_audio (optional until assembly)",
    };
  }
  if (asset.assetType !== "scene_mixed_audio") {
    return {
      name: "scene_mixed_audio_asset_valid",
      pass: false,
      detail: "active pointer is not scene_mixed_audio",
    };
  }
  if (asset.status !== "ready") {
    return {
      name: "scene_mixed_audio_asset_valid",
      pass: false,
      detail: `scene_mixed_audio status=${asset.status}`,
    };
  }
  const m = asObj(asset.metadata);
  const rel = assetRelPath(asset.uri);
  if (!m || !rel) {
    return {
      name: "scene_mixed_audio_asset_valid",
      pass: false,
      detail: "scene_mixed_audio metadata or uri invalid",
    };
  }
  const outputRoot = assetRootAbsolutePath();
  const abs = resolve(outputRoot, rel);
  const expectedDurationSec =
    typeof m.expectedDurationSec === "number" && m.expectedDurationSec > 0
      ? m.expectedDurationSec
      : 8;
  const soundtrackRequired = m.soundtrackRequired === true;
  const ambientRequired = m.ambientRequired === true;
  const silenceIntent = m.silenceIntent === true;
  const v = await validateMixedAudio({
    absolutePath: abs,
    expectedDurationSec,
    soundtrackRequired,
    ambientRequired,
    silenceIntent,
  });
  if (!v.ok) {
    return {
      name: "scene_mixed_audio_asset_valid",
      pass: false,
      detail: v.failureReason ?? "scene_mixed_audio_probe_failed",
    };
  }
  return {
    name: "scene_mixed_audio_asset_valid",
    pass: true,
    detail: "scene_mixed_audio asset valid on disk",
  };
}
