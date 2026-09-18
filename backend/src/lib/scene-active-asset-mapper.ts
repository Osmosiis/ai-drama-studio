import { SceneActiveAssetDtoSchema } from "@ai-drama/contracts";
import type { SceneActiveAsset } from "@prisma/client";

export function toSceneActiveAssetDto(a: SceneActiveAsset) {
  return SceneActiveAssetDtoSchema.parse({
    id: a.id,
    sceneId: a.sceneId,
    assetType: a.assetType,
    assetId: a.assetId,
    updatedAt: a.updatedAt.toISOString(),
  });
}
