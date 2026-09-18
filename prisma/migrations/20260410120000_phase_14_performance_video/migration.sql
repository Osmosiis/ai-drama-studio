-- CreateEnum
CREATE TYPE "OutputPipeline" AS ENUM ('illustrated_cinematic', 'performance_video');

-- AlterEnum: PipelineStage
ALTER TYPE "PipelineStage" ADD VALUE 'performance_generation';

-- AlterEnum: AssetType (append new value)
ALTER TYPE "AssetType" ADD VALUE 'scene_performance_video';

-- AlterTable Project
ALTER TABLE "Project" ADD COLUMN "outputPipeline" "OutputPipeline" NOT NULL DEFAULT 'illustrated_cinematic';
ALTER TABLE "Project" ADD COLUMN "performanceProfile" JSONB;

-- AlterTable Scene
ALTER TABLE "Scene" ADD COLUMN "performancePlan" JSONB;
