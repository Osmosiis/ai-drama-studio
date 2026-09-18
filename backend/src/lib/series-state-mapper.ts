import type { SeriesState } from "@prisma/client";
import { SeriesStateDtoSchema } from "@ai-drama/contracts";

export function toSeriesStateDto(s: SeriesState) {
  return SeriesStateDtoSchema.parse({
    id: s.id,
    projectId: s.projectId,
    currentEpisode: s.currentEpisode,
    knownSecrets: s.knownSecrets,
    unresolvedConflicts: s.unresolvedConflicts,
    relationshipStates: s.relationshipStates,
    emotionalStates: s.emotionalStates,
    wardrobeStates: s.wardrobeStates,
    locationStates: s.locationStates,
  });
}
