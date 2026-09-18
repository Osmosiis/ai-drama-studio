import type { Character } from "@prisma/client";
import { CharacterDtoSchema } from "@ai-drama/contracts";

export function toCharacterDto(c: Character) {
  return CharacterDtoSchema.parse({
    id: c.id,
    projectId: c.projectId,
    name: c.name,
    role: c.role,
    ageRange: c.ageRange,
    appearanceTraits: c.appearanceTraits,
    wardrobeTraits: c.wardrobeTraits,
    personalityTraits: c.personalityTraits,
    emotionalProfile: c.emotionalProfile,
    voiceProfile: c.voiceProfile,
    referenceAssetIds: c.referenceAssetIds,
  });
}
