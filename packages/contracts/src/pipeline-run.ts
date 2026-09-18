import { z } from "zod";
import { PipelineCheckpointSchema } from "./checkpoint.js";
import { PipelineRunStatusSchema, PipelineStageSchema } from "./enums.js";

export type { PipelineRunStatus } from "@ai-drama/pipeline";

export const PipelineRunDtoSchema = z.object({
  id: z.string().uuid(),
  projectId: z.string().uuid(),
  currentStage: PipelineStageSchema,
  status: PipelineRunStatusSchema,
  checkpoint: z
    .union([PipelineCheckpointSchema, z.record(z.string(), z.unknown())])
    .nullable(),
  errorMessage: z.string().nullable(),
  startedAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
  completedAt: z.string().datetime().nullable(),
});

export type PipelineRunDto = z.infer<typeof PipelineRunDtoSchema>;

/** Returned from POST /projects/:id/pipeline/advance on success. */
export const PipelineAdvanceTimingSchema = z.object({
  /** Main work for this click (planning or continuity), when applicable */
  workDurationMs: z.number().int().nonnegative().nullable(),
  workKind: z.enum([
    "planning",
    "continuity",
    "script",
    "scene_planning",
    "performance_generation",
    "media_generation",
    "audio_generation",
    "subtitle_generation",
    "assembly",
    "validation",
    "repair",
    "none",
  ]),
  /** Wall time for the full advance HTTP handler */
  totalDurationMs: z.number().int().nonnegative(),
});

export type PipelineAdvanceTiming = z.infer<typeof PipelineAdvanceTimingSchema>;

export const PipelineAdvanceResponseSchema = z.object({
  run: PipelineRunDtoSchema,
  completed: z.boolean(),
  timing: PipelineAdvanceTimingSchema.optional(),
});

export type PipelineAdvanceResponse = z.infer<typeof PipelineAdvanceResponseSchema>;
