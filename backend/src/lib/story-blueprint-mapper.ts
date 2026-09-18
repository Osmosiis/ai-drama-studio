import type { StoryBlueprint } from "@prisma/client";
import { StoryBlueprintDtoSchema } from "@ai-drama/contracts";

export function toStoryBlueprintDto(b: StoryBlueprint) {
  return StoryBlueprintDtoSchema.parse({
    id: b.id,
    projectId: b.projectId,
    summary: b.summary,
    premise: b.premise,
    tone: b.tone,
    dramaticArc: b.dramaticArc,
    totalParts: b.totalParts,
    pacingProfile: b.pacingProfile ?? null,
  });
}
