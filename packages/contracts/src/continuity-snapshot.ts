import { z } from "zod";
import { JsonBlobSchema } from "./json.js";

export const ContinuitySnapshotDtoSchema = z.object({
  id: z.string().uuid(),
  projectId: z.string().uuid(),
  payload: JsonBlobSchema,
  createdAt: z.string().datetime(),
});

export type ContinuitySnapshotDto = z.infer<typeof ContinuitySnapshotDtoSchema>;
