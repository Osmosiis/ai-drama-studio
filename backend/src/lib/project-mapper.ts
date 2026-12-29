import type { Project } from "@prisma/client";
import type { ProjectDto } from "@ai-drama/contracts";

export function toProjectDto(p: Project): ProjectDto {
  return {
    id: p.id,
    accountId: p.accountId,
    title: p.title,
    sourceStory: p.sourceStory,
    sourceLanguage: p.sourceLanguage,
    targetLanguage: p.targetLanguage,
    mode: p.mode as ProjectDto["mode"],
    stylePreset: p.stylePreset,
    targetDurationSec: p.targetDurationSec,
    autoPartsEnabled: p.autoPartsEnabled,
    outputPipeline: p.outputPipeline as ProjectDto["outputPipeline"],
    performanceProfile:
      p.performanceProfile && typeof p.performanceProfile === "object" && !Array.isArray(p.performanceProfile)
        ? (p.performanceProfile as Record<string, unknown>)
        : null,
    providerSelections:
      p.providerSelections && typeof p.providerSelections === "object" && !Array.isArray(p.providerSelections)
        ? (p.providerSelections as ProjectDto["providerSelections"])
        : null,
    status: p.status as ProjectDto["status"],
    createdAt: p.createdAt.toISOString(),
    updatedAt: p.updatedAt.toISOString(),
  };
}
