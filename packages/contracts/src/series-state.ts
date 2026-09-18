import { z } from "zod";
import { JsonBlobSchema } from "./json.js";

export const SeriesStateDtoSchema = z.object({
  id: z.string().uuid(),
  projectId: z.string().uuid(),
  currentEpisode: z.number().int().nonnegative(),
  knownSecrets: JsonBlobSchema,
  unresolvedConflicts: JsonBlobSchema,
  relationshipStates: JsonBlobSchema,
  emotionalStates: JsonBlobSchema,
  wardrobeStates: JsonBlobSchema,
  locationStates: JsonBlobSchema,
});

export type SeriesStateDto = z.infer<typeof SeriesStateDtoSchema>;
