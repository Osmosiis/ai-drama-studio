CREATE TABLE "PaidAttempt" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "scopeId" TEXT NOT NULL,
    "capability" TEXT NOT NULL,
    "attempt" INTEGER NOT NULL,
    "status" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "requestKey" TEXT,
    "providerJobId" TEXT,
    "error" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "PaidAttempt_pkey" PRIMARY KEY ("id")
);
CREATE TABLE "PaidAttemptApproval" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "scopeId" TEXT NOT NULL,
    "capability" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "PaidAttemptApproval_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "PaidAttempt_projectId_scopeId_capability_attempt_key" ON "PaidAttempt"("projectId", "scopeId", "capability", "attempt");
CREATE INDEX "PaidAttemptApproval_projectId_scopeId_capability_idx" ON "PaidAttemptApproval"("projectId", "scopeId", "capability");
ALTER TABLE "PaidAttempt" ADD CONSTRAINT "PaidAttempt_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "PaidAttemptApproval" ADD CONSTRAINT "PaidAttemptApproval_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;
