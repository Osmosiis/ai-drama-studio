import { prisma } from "../lib/prisma.js";

export async function emitBudgetEvent(input: {
  projectId: string;
  runId?: string;
  stage: string;
  level?: "info" | "warn" | "error";
  message: string;
  payload: Record<string, unknown>;
}) {
  await prisma.pipelineEvent.create({
    data: {
      projectId: input.projectId,
      ...(input.runId ? { runId: input.runId } : {}),
      stage: input.stage,
      level: input.level ?? "warn",
      message: input.message,
      payload: { budget: true, ...input.payload },
    },
  });
}
