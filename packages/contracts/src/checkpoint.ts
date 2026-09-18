import { z } from "zod";
import { PipelineStageSchema } from "./enums.js";

/**
 * Structured pipeline checkpoint (stored on PipelineRun.checkpoint).
 * Workers merge partial updates; `v` bumps only on breaking shape changes.
 */
export const PipelineCheckpointSchema = z
  .object({
    v: z.number().int().positive(),
    lastPersistedAt: z.string().datetime().optional(),
    completedStages: z.array(PipelineStageSchema).optional(),
    inFlight: z
      .object({
        stage: PipelineStageSchema,
        episodeId: z.string().uuid().optional(),
        sceneIds: z.array(z.string().uuid()).optional(),
      })
      .optional(),
    repair: z
      .object({
        cycle: z.number().int().nonnegative(),
        sceneIds: z.array(z.string().uuid()),
      })
      .optional(),
  })
  .passthrough();

export type PipelineCheckpoint = z.infer<typeof PipelineCheckpointSchema>;
