import type { Asset, Character, Location, Scene } from "@prisma/client";
import { resolve } from "node:path";
import { serverEnv } from "../config/env.js";
import type { CharacterPortraitRef } from "../media-generation/character-reference-resolve.js";
import { portraitAbsolutePathsForOpenAi } from "../media-generation/character-reference-resolve.js";
import {
  averageHash8x8FromPath,
  hammingDistance64,
  vfCenterSquareCrop8x8,
  vfFullFrame8x8,
} from "./image-average-hash.js";

export type VisualDriftCheck = { name: string; pass: boolean; detail?: string };

function assetAbsolutePath(outputRoot: string, uri: string): string | null {
  if (!uri.startsWith("asset:///")) return null;
  return resolve(outputRoot, uri.slice("asset:///".length)).replace(/\\/g, "/");
}

/**
 * Heuristic visual continuity signals (Phase 13.1b): average-hash similarity vs reference portraits
 * and consecutive scene stills. Not semantic face ID — surfaces likely drift for operator review / repair.
 */
export async function validateVisualDriftForScene(input: {
  outputRoot: string;
  scene: Scene;
  characters: Character[];
  locations: Location[];
  portraitRefs: CharacterPortraitRef[];
  activeStill: Asset | null;
  previousSceneActiveStill: Asset | null;
}): Promise<{ checks: VisualDriftCheck[]; characterDriftFlags: Record<string, string> }> {
  const mode = serverEnv.VISUAL_DRIFT_MODE;
  if (mode === "off") {
    return { checks: [], characterDriftFlags: {} };
  }

  const enforce = mode === "enforce";
  const reportOnly = mode === "report";
  const refMax = serverEnv.VISUAL_DRIFT_REF_MAX_HAMMING;
  const chainMax = serverEnv.VISUAL_DRIFT_CHAIN_MAX_HAMMING;

  const checks: VisualDriftCheck[] = [];
  const characterDriftFlags: Record<string, string> = {};

  const still = input.activeStill;
  if (!still || still.status !== "ready") {
    checks.push({
      name: "visual_drift_skipped_no_still",
      pass: true,
      detail: "No ready scene_still for drift probes",
    });
    return { checks, characterDriftFlags };
  }

  const m = still.metadata as Record<string, unknown> | null;
  const fmt = m && typeof m.format === "string" ? m.format : "";
  if (fmt !== "png" && fmt !== "webp") {
    checks.push({
      name: "visual_drift_skipped_format",
      pass: true,
      detail: `Drift probes skipped for format=${fmt || "unknown"}`,
    });
    return { checks, characterDriftFlags };
  }

  const stillPath = assetAbsolutePath(input.outputRoot, still.uri);
  if (!stillPath) {
    checks.push({
      name: "visual_drift_skipped_uri",
      pass: true,
      detail: "Invalid still uri",
    });
    return { checks, characterDriftFlags };
  }

  // --- Reference vs center-crop (per portrait) ---
  let minRefHamming = 64;
  const portraitPaths = portraitAbsolutePathsForOpenAi(input.outputRoot, input.portraitRefs, 6);
  const stillCropHash = await averageHash8x8FromPath(stillPath, vfCenterSquareCrop8x8());
  if (stillCropHash === null) {
    checks.push({
      name: "visual_drift_reference_similarity",
      pass: reportOnly || !enforce,
      detail: enforce ? "ffmpeg hash failed for scene still (cannot assess reference drift)" : "hash_unavailable",
    });
  } else if (portraitPaths.length === 0) {
    checks.push({
      name: "visual_drift_reference_similarity",
      pass: true,
      detail: reportOnly
        ? JSON.stringify({ minHammingToRef: null, note: "no_portrait_assets" })
        : "no reference portraits",
    });
  } else {
    let refCompared = 0;
    for (let i = 0; i < portraitPaths.length; i++) {
      const pPath = portraitPaths[i]!;
      const pref = await averageHash8x8FromPath(pPath, vfCenterSquareCrop8x8());
      if (pref === null) continue;
      refCompared += 1;
      const d = hammingDistance64(stillCropHash, pref);
      if (d < minRefHamming) minRefHamming = d;
      const chRef = input.portraitRefs[i];
      if (chRef && d > refMax) {
        characterDriftFlags[chRef.characterId] = `ref_hamming=${d}`;
      }
    }
    const passRef =
      refCompared === 0 ? !enforce : minRefHamming <= refMax;
    checks.push({
      name: "visual_drift_reference_similarity",
      pass: reportOnly ? true : passRef,
      detail: reportOnly
        ? JSON.stringify({
            minHammingToRef: refCompared ? minRefHamming : null,
            threshold: refMax,
            portraitCount: portraitPaths.length,
            compared: refCompared,
          })
        : `minHamming=${minRefHamming} threshold=${refMax} compared=${refCompared}/${portraitPaths.length}`,
    });
  }

  // --- Consecutive scene composition (full-frame hash) ---
  const prev = input.previousSceneActiveStill;
  if (!prev || prev.status !== "ready") {
    checks.push({
      name: "visual_drift_episode_chain",
      pass: true,
      detail: "no previous scene still in episode",
    });
  } else {
    const prevPath = assetAbsolutePath(input.outputRoot, prev.uri);
    if (!prevPath) {
      checks.push({
        name: "visual_drift_episode_chain",
        pass: true,
        detail: "previous still uri invalid",
      });
    } else {
      const h0 = await averageHash8x8FromPath(prevPath, vfFullFrame8x8());
      const h1 = await averageHash8x8FromPath(stillPath, vfFullFrame8x8());
      if (h0 === null || h1 === null) {
        checks.push({
          name: "visual_drift_episode_chain",
          pass: reportOnly || !enforce,
          detail: enforce ? "ffmpeg hash failed for chain compare" : "hash_unavailable",
        });
      } else {
        const chainHamming = hammingDistance64(h0, h1);
        const passChain = chainHamming <= chainMax;
        checks.push({
          name: "visual_drift_episode_chain",
          pass: reportOnly ? true : passChain,
          detail: reportOnly
            ? JSON.stringify({ chainHamming, threshold: chainMax })
            : `chainHamming=${chainHamming} threshold=${chainMax}`,
        });
      }
    }
  }

  // --- Textual: named characters in prompt without absurd claims ---
  const prompt = `${input.scene.prompt ?? ""} ${input.scene.fallbackPrompt ?? ""}`.toLowerCase();
  const mentioned: string[] = [];
  for (const ch of input.characters) {
    const n = ch.name.trim();
    if (n.length >= 2 && prompt.includes(n.toLowerCase())) mentioned.push(n);
  }
  checks.push({
    name: "visual_drift_prompt_cast_mentions",
    pass: true,
    detail:
      mentioned.length > 0
        ? `characters_named_in_prompt: ${mentioned.join(", ")}`
        : "no explicit character names in prompt (heuristic only)",
  });

  // --- Location palette hint (very weak): compare still vs location description length / presence ---
  const locHint = input.locations[0];
  const locDescLen = locHint?.description?.length ?? 0;
  checks.push({
    name: "visual_drift_location_context_hint",
    pass: true,
    detail: JSON.stringify({
      locationsModeled: input.locations.length,
      primaryLocationDescChars: locDescLen,
      note: "no pixel-level location match in 13.1b",
    }),
  });

  return { checks, characterDriftFlags };
}
