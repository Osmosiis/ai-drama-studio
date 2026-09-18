import type { Prisma } from "@prisma/client";
import type { PipelineStage } from "@ai-drama/pipeline";

type CheckpointRecord = Record<string, unknown>;

function asRecord(value: unknown): CheckpointRecord {
  if (typeof value === "object" && value !== null && !Array.isArray(value)) {
    return { ...(value as CheckpointRecord) };
  }
  return {};
}

function isPipelineStage(value: unknown): value is PipelineStage {
  return typeof value === "string";
}

/** Prisma Json columns use InputJsonValue; plain objects with JSON-safe values satisfy it. */
function asCheckpointJson(data: CheckpointRecord): Prisma.InputJsonValue {
  return data as Prisma.InputJsonValue;
}

/** Initial checkpoint when a run starts at `intake`. */
export function initialCheckpoint(): Prisma.InputJsonValue {
  const now = new Date().toISOString();
  return asCheckpointJson({
    v: 1,
    lastPersistedAt: now,
    completedStages: [] as string[],
    inFlight: { stage: "intake" as PipelineStage },
  });
}

/** After advancing from `from` to `to`, persist progress for resumability. */
export function mergeAdvanceCheckpoint(
  previous: unknown,
  from: PipelineStage,
  to: PipelineStage,
): Prisma.InputJsonValue {
  const base = asRecord(previous);
  const completedStages = new Set<string>(
    Array.isArray(base.completedStages)
      ? (base.completedStages as string[])
      : [],
  );
  completedStages.add(from);
  return asCheckpointJson({
    ...base,
    v: typeof base.v === "number" ? base.v : 1,
    lastPersistedAt: new Date().toISOString(),
    completedStages: [...completedStages],
    inFlight: { stage: to },
  });
}

export function mergeCompleteCheckpoint(previous: unknown): Prisma.InputJsonValue {
  const base = asRecord(previous);
  if ("inFlight" in base) delete base.inFlight;
  const completedStages = new Set<string>(
    Array.isArray(base.completedStages)
      ? (base.completedStages as string[])
      : [],
  );
  completedStages.add("export");
  return asCheckpointJson({
    ...base,
    v: typeof base.v === "number" ? base.v : 1,
    lastPersistedAt: new Date().toISOString(),
    completedStages: [...completedStages],
    pipelineComplete: true,
  });
}

export function inFlightStageFromCheckpoint(previous: unknown): PipelineStage | null {
  const base = asRecord(previous);
  const inFlight = asRecord(base.inFlight);
  return isPipelineStage(inFlight.stage) ? inFlight.stage : null;
}

export function mergeInFlightCheckpoint(
  previous: unknown,
  stage: PipelineStage,
  sceneIds?: string[],
): Prisma.InputJsonValue {
  const base = asRecord(previous);
  const inFlight: Record<string, unknown> = { stage };
  if (sceneIds && sceneIds.length > 0) inFlight.sceneIds = sceneIds;
  return asCheckpointJson({
    ...base,
    v: typeof base.v === "number" ? base.v : 1,
    lastPersistedAt: new Date().toISOString(),
    inFlight,
  });
}
