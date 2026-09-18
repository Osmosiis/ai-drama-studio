-- CreateTable
CREATE TABLE "SceneActiveAsset" (
    "id" TEXT NOT NULL,
    "sceneId" TEXT NOT NULL,
    "assetType" "AssetType" NOT NULL,
    "assetId" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SceneActiveAsset_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "SceneActiveAsset_sceneId_assetType_key" ON "SceneActiveAsset"("sceneId", "assetType");

-- CreateIndex
CREATE INDEX "SceneActiveAsset_assetId_idx" ON "SceneActiveAsset"("assetId");

-- AddForeignKey
ALTER TABLE "SceneActiveAsset" ADD CONSTRAINT "SceneActiveAsset_sceneId_fkey" FOREIGN KEY ("sceneId") REFERENCES "Scene"("id") ON DELETE CASCADE ON UPDATE CASCADE;
