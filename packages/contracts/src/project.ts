import { z } from "zod";
import { OutputModeSchema, OutputPipelineSchema, ProjectStatusSchema } from "./enums.js";

export const ProjectProviderSelectionsSchema = z
  .object({
    planning: z.enum(["openai", "anthropic", "heuristic"]).optional(),
    scenePlanning: z.enum(["openai", "anthropic", "heuristic"]).optional(),
    image: z.enum(["openai", "heuristic"]).optional(),
    video: z.enum(["openai", "runway", "off"]).optional(),
    narration: z.enum(["elevenlabs", "off"]).optional(),
  })
  .strict();
export type ProjectProviderSelections = z.infer<typeof ProjectProviderSelectionsSchema>;

export const CreateProjectBodySchema = z.object({
  title: z.string().min(1).max(500),
  sourceStory: z.string().min(1),
  sourceLanguage: z.string().min(2).max(32),
  targetLanguage: z.string().min(2).max(32),
  mode: OutputModeSchema,
  stylePreset: z.string().min(1).max(128),
  targetDurationSec: z.number().int().positive().optional(),
  autoPartsEnabled: z.boolean().optional(),
  outputPipeline: OutputPipelineSchema.optional(),
  performanceProfile: z.record(z.unknown()).nullable().optional(),
  providerSelections: ProjectProviderSelectionsSchema.optional(),
});

export type CreateProjectBody = z.infer<typeof CreateProjectBodySchema>;

export const ProjectDtoSchema = z.object({
  id: z.string().uuid(),
  accountId: z.string().uuid().nullable(),
  title: z.string(),
  sourceStory: z.string(),
  sourceLanguage: z.string(),
  targetLanguage: z.string(),
  mode: OutputModeSchema,
  stylePreset: z.string(),
  targetDurationSec: z.number().nullable(),
  autoPartsEnabled: z.boolean(),
  outputPipeline: OutputPipelineSchema,
  performanceProfile: z.record(z.unknown()).nullable(),
  providerSelections: ProjectProviderSelectionsSchema.nullable(),
  status: ProjectStatusSchema,
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});

export type ProjectDto = z.infer<typeof ProjectDtoSchema>;

/** Partial update — all fields optional; send only what changed. */
export const UpdateProjectBodySchema = z
  .object({
    title: z.string().min(1).max(500).optional(),
    sourceStory: z.string().min(1).optional(),
    sourceLanguage: z.string().min(2).max(32).optional(),
    targetLanguage: z.string().min(2).max(32).optional(),
    mode: OutputModeSchema.optional(),
    stylePreset: z.string().min(1).max(128).optional(),
    targetDurationSec: z.number().int().positive().nullable().optional(),
    autoPartsEnabled: z.boolean().optional(),
    outputPipeline: OutputPipelineSchema.optional(),
    performanceProfile: z.record(z.unknown()).nullable().optional(),
    providerSelections: ProjectProviderSelectionsSchema.nullable().optional(),
  })
  .strict();

export type UpdateProjectBody = z.infer<typeof UpdateProjectBodySchema>;
