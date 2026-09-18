import { z } from "zod";
import { AssetOwnerTypeSchema, AssetStatusSchema, AssetTypeSchema } from "./enums.js";
import { JsonBlobSchema } from "./json.js";

export const AssetDtoSchema = z.object({
  id: z.string().uuid(),
  ownerType: AssetOwnerTypeSchema,
  ownerId: z.string().uuid(),
  assetType: AssetTypeSchema,
  uri: z.string(),
  metadata: JsonBlobSchema.optional().nullable(),
  version: z.number().int().positive(),
  status: AssetStatusSchema,
  projectId: z.string().uuid().nullable(),
  createdAt: z.string().datetime(),
});

export type AssetDto = z.infer<typeof AssetDtoSchema>;
