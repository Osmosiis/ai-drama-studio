import type { Character } from "@prisma/client";
import { resolve } from "node:path";
import { prisma } from "../lib/prisma.js";
import { stableHash } from "../lib/cache-key.js";

/** Resolved portrait used for prompts, fingerprinting, and Phase 13.1 OpenAI edits. */
export type CharacterPortraitRef = {
  characterId: string;
  name: string;
  role: string;
  assetId: string;
  uri: string;
  version: number;
};

export type UnresolvedCharacterRef = {
  characterId: string;
  name: string;
  missingAssetIds: string[];
};

export type CharacterReferenceResolveResult = {
  /** Stable hash of resolved portrait set (invalidates cache when refs change). */
  fingerprint: string;
  portraits: CharacterPortraitRef[];
  unresolved: UnresolvedCharacterRef[];
  /** True when any character listed reference ids that did not resolve to ready character_portrait assets. */
  hasReferenceGaps: boolean;
};

function parseReferenceIds(raw: unknown): string[] {
  if (raw == null) return [];
  if (Array.isArray(raw)) {
    return raw.filter((x): x is string => typeof x === "string" && x.length > 0);
  }
  if (typeof raw === "string") {
    try {
      const j = JSON.parse(raw) as unknown;
      if (Array.isArray(j)) return j.filter((x): x is string => typeof x === "string" && x.length > 0);
    } catch {
      return [];
    }
  }
  return [];
}

/**
 * Load ready `character_portrait` assets referenced on each Character.referenceAssetIds.
 * Used for cache fingerprinting and Phase 13 prompt reinforcement (DALL·E is text-only; refs are identity anchors).
 */
export async function resolveCharacterReferencePortraits(
  projectId: string,
  characters: Character[],
): Promise<CharacterReferenceResolveResult> {
  const portraits: CharacterPortraitRef[] = [];
  const unresolved: UnresolvedCharacterRef[] = [];

  for (const ch of characters) {
    const ids = parseReferenceIds(ch.referenceAssetIds);
    if (ids.length === 0) continue;

    const found: CharacterPortraitRef[] = [];
    const missing: string[] = [];

    for (const assetId of ids) {
      const asset = await prisma.asset.findFirst({
        where: {
          id: assetId,
          projectId,
          ownerType: "character",
          ownerId: ch.id,
          assetType: "character_portrait",
          status: "ready",
        },
      });
      if (!asset) {
        missing.push(assetId);
        continue;
      }
      found.push({
        characterId: ch.id,
        name: ch.name,
        role: ch.role,
        assetId: asset.id,
        uri: asset.uri,
        version: asset.version,
      });
    }

    if (missing.length) {
      unresolved.push({ characterId: ch.id, name: ch.name, missingAssetIds: missing });
    }
    portraits.push(...found);
  }

  const dedup = new Map<string, CharacterPortraitRef>();
  for (const p of portraits) {
    dedup.set(`${p.characterId}:${p.assetId}`, p);
  }
  const unique = [...dedup.values()].sort((a, b) =>
    a.characterId === b.characterId ? a.assetId.localeCompare(b.assetId) : a.characterId.localeCompare(b.characterId),
  );

  const fingerprint = stableHash(
    unique.map((p) => ({ characterId: p.characterId, assetId: p.assetId, version: p.version })),
  );

  return {
    fingerprint,
    portraits: unique,
    unresolved,
    hasReferenceGaps: unresolved.length > 0,
  };
}

/** Local filesystem paths for a conditioned image provider (max N to cap token/cost). */
export function portraitAbsolutePathsForImageProvider(
  outputRoot: string,
  portraits: CharacterPortraitRef[],
  max = 8,
): string[] {
  const out: string[] = [];
  for (const p of portraits.slice(0, max)) {
    if (!p.uri.startsWith("asset:///")) continue;
    const rel = p.uri.slice("asset:///".length);
    out.push(resolve(outputRoot, rel).replace(/\\/g, "/"));
  }
  return out;
}

/** @deprecated Use portraitAbsolutePathsForImageProvider. */
export const portraitAbsolutePathsForOpenAi = portraitAbsolutePathsForImageProvider;
