import { z } from "zod";
import { EpisodeStatusSchema } from "./enums.js";
import { SceneDtoSchema } from "./scene.js";

export const EpisodeDtoSchema = z.object({
  id: z.string().uuid(),
  projectId: z.string().uuid(),
  partNumber: z.number().int().positive(),
  title: z.string(),
  hook: z.string().nullable(),
  ending: z.string().nullable(),
  status: EpisodeStatusSchema,
  durationTargetSec: z.number().int().nullable(),
  continuitySnapshotId: z.string().uuid().nullable(),
});

export type EpisodeDto = z.infer<typeof EpisodeDtoSchema>;

export const EpisodeWithScenesDtoSchema = EpisodeDtoSchema.extend({
  scenes: z.array(SceneDtoSchema),
});

export type EpisodeWithScenesDto = z.infer<typeof EpisodeWithScenesDtoSchema>;
