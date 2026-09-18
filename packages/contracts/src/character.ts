import { z } from "zod";
import { JsonBlobSchema } from "./json.js";

export const CharacterDtoSchema = z.object({
  id: z.string().uuid(),
  projectId: z.string().uuid(),
  name: z.string(),
  role: z.string(),
  ageRange: z.string().nullable(),
  appearanceTraits: JsonBlobSchema,
  wardrobeTraits: JsonBlobSchema,
  personalityTraits: JsonBlobSchema,
  emotionalProfile: JsonBlobSchema.optional().nullable(),
  voiceProfile: JsonBlobSchema.optional().nullable(),
  referenceAssetIds: JsonBlobSchema.optional().nullable(),
});

export type CharacterDto = z.infer<typeof CharacterDtoSchema>;
