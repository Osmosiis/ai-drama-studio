import type { Character } from "@prisma/client";
import {
  resolveCharacterReferencePortraits,
  type CharacterReferenceResolveResult,
} from "../media-generation/character-reference-resolve.js";

export type PerformanceCharacterRefContext = Pick<
  CharacterReferenceResolveResult,
  "fingerprint" | "portraits" | "unresolved" | "hasReferenceGaps"
>;

export async function buildPerformanceCharacterReferences(
  projectId: string,
  characters: Character[],
): Promise<PerformanceCharacterRefContext> {
  return resolveCharacterReferencePortraits(projectId, characters);
}
