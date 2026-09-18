import { z } from "zod";
import { JsonBlobSchema } from "./json.js";

export const StoryBlueprintDtoSchema = z.object({
  id: z.string().uuid(),
  projectId: z.string().uuid(),
  summary: z.string(),
  premise: z.string(),
  tone: z.string(),
  dramaticArc: JsonBlobSchema,
  totalParts: z.number().int().positive(),
  pacingProfile: JsonBlobSchema.optional().nullable(),
});

export type StoryBlueprintDto = z.infer<typeof StoryBlueprintDtoSchema>;
