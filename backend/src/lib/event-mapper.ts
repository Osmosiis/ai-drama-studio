import type { PipelineEvent } from "@prisma/client";
import { PipelineEventDtoSchema } from "@ai-drama/contracts";

const LEVELS = ["debug", "info", "warn", "error"] as const;

function normalizeLevel(raw: string): (typeof LEVELS)[number] {
  return LEVELS.includes(raw as (typeof LEVELS)[number])
    ? (raw as (typeof LEVELS)[number])
    : "info";
}

export function toPipelineEventDto(e: PipelineEvent) {
  return PipelineEventDtoSchema.parse({
    id: e.id,
    projectId: e.projectId,
    runId: e.runId,
    stage: e.stage,
    level: normalizeLevel(e.level),
    message: e.message,
    payload: e.payload ?? null,
    createdAt: e.createdAt.toISOString(),
  });
}
