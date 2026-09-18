-- AlterTable
ALTER TABLE "ValidationResult"
ADD COLUMN "failureType" TEXT,
ADD COLUMN "repairStage" TEXT,
ADD COLUMN "repairTriggered" BOOLEAN NOT NULL DEFAULT false;
