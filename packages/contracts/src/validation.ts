import { z } from "zod";
import { AssetOwnerTypeSchema } from "./enums.js";

export const ValidationCheckSchema = z.object({
  name: z.string(),
  pass: z.boolean(),
  detail: z.string().optional(),
});

export const ValidationResultDtoSchema = z.object({
  id: z.string().uuid(),
  ownerType: AssetOwnerTypeSchema,
  ownerId: z.string().uuid(),
  checks: z.array(ValidationCheckSchema),
  score: z.number().min(0).max(1),
  passFail: z.enum(["pass", "fail"]),
  failureType: z.string().nullable().optional(),
  failureReason: z.string().nullable(),
  suggestedRepair: z.string().nullable(),
  repairStage: z.string().nullable().optional(),
  repairTriggered: z.boolean().optional(),
  createdAt: z.string().datetime(),
});

export type ValidationResultDto = z.infer<typeof ValidationResultDtoSchema>;
