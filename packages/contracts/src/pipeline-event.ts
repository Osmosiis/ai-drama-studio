import { z } from "zod";
import { JsonBlobSchema } from "./json.js";

export const PipelineEventLevelSchema = z.enum([
  "debug",
  "info",
  "warn",
  "error",
]);

export const PipelineEventDtoSchema = z.object({
  id: z.string().uuid(),
  projectId: z.string().uuid(),
  runId: z.string().uuid().nullable(),
  stage: z.string(),
  level: PipelineEventLevelSchema,
  message: z.string(),
  payload: JsonBlobSchema.optional().nullable(),
  createdAt: z.string().datetime(),
});

export type PipelineEventDto = z.infer<typeof PipelineEventDtoSchema>;
