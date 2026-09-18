import { z } from "zod";
import { AssetOwnerTypeSchema, PipelineStageSchema } from "./enums.js";
import { ValidationCheckSchema } from "./validation.js";

/**
 * Worker job envelope — queue implementations must preserve idempotency keys.
 */
export const WorkerJobPayloadSchema = z.object({
  projectId: z.string().uuid(),
  runId: z.string().uuid(),
  stage: PipelineStageSchema,
  targetRef: z
    .object({
      kind: z.enum(["scene", "episode", "project"]),
      id: z.string().uuid(),
    })
    .optional(),
  inputSnapshotVersion: z.number().int().nonnegative(),
  idempotencyKey: z.string().min(8),
});

export type WorkerJobPayload = z.infer<typeof WorkerJobPayloadSchema>;

/**
 * Worker completion message — orchestrator merges DB state from persisted refs.
 */
export const WorkerJobResultSchema = z.object({
  runId: z.string().uuid(),
  stage: PipelineStageSchema,
  outcome: z.enum(["success", "retry_scheduled", "fatal"]),
  outputSnapshotVersion: z.number().int().nonnegative().optional(),
  errorCode: z.string().optional(),
  persistedEntityRefs: z
    .array(
      z.object({
        entity: z.enum([
          "project",
          "episode",
          "scene",
          "asset",
          "validation_result",
        ]),
        id: z.string().uuid(),
      }),
    )
    .optional(),
});

export type WorkerJobResult = z.infer<typeof WorkerJobResultSchema>;

/**
 * Validation module boundary — implementors return structured results stored on ValidationResult.
 */
export const ValidationModuleInputSchema = z.object({
  ownerType: AssetOwnerTypeSchema,
  ownerId: z.string().uuid(),
  artifactUri: z.string().optional(),
  context: z.record(z.string(), z.unknown()).optional(),
});

export type ValidationModuleInput = z.infer<typeof ValidationModuleInputSchema>;

export const ValidationModuleOutputSchema = z.object({
  checks: z.array(ValidationCheckSchema),
  score: z.number().min(0).max(1),
  passFail: z.enum(["pass", "fail"]),
  failureReason: z.string().nullable().optional(),
  suggestedRepair: z.string().nullable().optional(),
});

export type ValidationModuleOutput = z.infer<typeof ValidationModuleOutputSchema>;
