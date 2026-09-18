import { z } from "zod";
import { JsonBlobSchema } from "./json.js";
import { SceneStatusSchema } from "./enums.js";

export const SceneDtoSchema = z.object({
  id: z.string().uuid(),
  episodeId: z.string().uuid(),
  sceneNumber: z.number().int().positive(),
  beatType: z.string().nullable(),
  sceneSummary: z.string().nullable(),
  prompt: z.string().nullable(),
  fallbackPrompt: z.string().nullable(),
  motionPlan: JsonBlobSchema.optional().nullable(),
  performancePlan: JsonBlobSchema.optional().nullable(),
  audioPlan: JsonBlobSchema.optional().nullable(),
  subtitlePlan: JsonBlobSchema.optional().nullable(),
  status: SceneStatusSchema,
  qualityScore: z.number().min(0).max(1).nullable(),
  retryCount: z.number().int().nonnegative(),
});

export type SceneDto = z.infer<typeof SceneDtoSchema>;
