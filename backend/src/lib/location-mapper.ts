import type { Location } from "@prisma/client";
import { LocationDtoSchema } from "@ai-drama/contracts";

export function toLocationDto(l: Location) {
  return LocationDtoSchema.parse({
    id: l.id,
    projectId: l.projectId,
    name: l.name,
    description: l.description,
    visualTraits: l.visualTraits,
    timeOfDayDefaults: l.timeOfDayDefaults,
    recurringUsage: l.recurringUsage,
  });
}
