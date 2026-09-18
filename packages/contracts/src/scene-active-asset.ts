import { z } from "zod";
import { AssetTypeSchema } from "./enums.js";

export const SceneActiveAssetDtoSchema = z.object({
  id: z.string().uuid(),
  sceneId: z.string().uuid(),
  assetType: AssetTypeSchema,
  assetId: z.string().uuid(),
  updatedAt: z.string().datetime(),
});

export type SceneActiveAssetDto = z.infer<typeof SceneActiveAssetDtoSchema>;
