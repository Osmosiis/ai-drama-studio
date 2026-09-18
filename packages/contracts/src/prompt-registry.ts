import { z } from "zod";
import { PipelineStageSchema } from "./enums.js";

export const PromptTemplateEntrySchema = z.object({
  id: z.string().min(1),
  path: z.string().min(1),
  stage: PipelineStageSchema,
  description: z.string(),
});

export const PromptRegistrySchema = z.object({
  version: z.number().int().positive(),
  templates: z.array(PromptTemplateEntrySchema),
});

export type PromptRegistry = z.infer<typeof PromptRegistrySchema>;
export type PromptTemplateEntry = z.infer<typeof PromptTemplateEntrySchema>;
