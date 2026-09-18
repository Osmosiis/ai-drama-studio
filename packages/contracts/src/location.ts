import { z } from "zod";
import { JsonBlobSchema } from "./json.js";

export const LocationDtoSchema = z.object({
  id: z.string().uuid(),
  projectId: z.string().uuid(),
  name: z.string(),
  description: z.string(),
  visualTraits: JsonBlobSchema,
  timeOfDayDefaults: JsonBlobSchema.optional().nullable(),
  recurringUsage: JsonBlobSchema.optional().nullable(),
});

export type LocationDto = z.infer<typeof LocationDtoSchema>;
