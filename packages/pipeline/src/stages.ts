/**
 * Canonical pipeline ordering. Advance only after stage gate passes.
 */
export const PIPELINE_STAGES = [
  "intake",
  "planning",
  "continuity_setup",
  "script_generation",
  "performance_generation",
  "media_generation",
  "audio_generation",
  "subtitle_generation",
  "assembly",
  "validation",
  "repair",
  "export",
] as const;

export type PipelineStage = (typeof PIPELINE_STAGES)[number];

export function isPipelineStage(value: string): value is PipelineStage {
  return (PIPELINE_STAGES as readonly string[]).includes(value);
}

export function nextStage(current: PipelineStage): PipelineStage | null {
  const i = PIPELINE_STAGES.indexOf(current);
  if (i < 0 || i >= PIPELINE_STAGES.length - 1) return null;
  return PIPELINE_STAGES[i + 1]!;
}

export function stageIndex(stage: PipelineStage): number {
  return PIPELINE_STAGES.indexOf(stage);
}
