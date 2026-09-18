import { AssetDtoSchema } from "@ai-drama/contracts";
import type { Asset } from "@prisma/client";

export function toAssetDto(a: Asset) {
  return AssetDtoSchema.parse({
    id: a.id,
    ownerType: a.ownerType,
    ownerId: a.ownerId,
    assetType: a.assetType,
    uri: a.uri,
    metadata: a.metadata ?? null,
    version: a.version,
    status: a.status,
    projectId: a.projectId ?? null,
    createdAt: a.createdAt.toISOString(),
  });
}
