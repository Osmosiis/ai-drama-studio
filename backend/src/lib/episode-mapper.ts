import type { Episode, Scene } from "@prisma/client";
import { EpisodeWithScenesDtoSchema } from "@ai-drama/contracts";

function toSceneDto(s: Scene) {
  return {
    id: s.id,
    episodeId: s.episodeId,
    sceneNumber: s.sceneNumber,
    beatType: s.beatType,
    sceneSummary: s.sceneSummary,
    prompt: s.prompt,
    fallbackPrompt: s.fallbackPrompt,
    motionPlan: s.motionPlan ?? null,
    performancePlan: s.performancePlan ?? null,
    audioPlan: s.audioPlan ?? null,
    subtitlePlan: s.subtitlePlan ?? null,
    status: s.status,
    qualityScore: s.qualityScore,
    retryCount: s.retryCount,
  };
}

export function toEpisodeWithScenesDto(ep: Episode & { scenes: Scene[] }) {
  return EpisodeWithScenesDtoSchema.parse({
    id: ep.id,
    projectId: ep.projectId,
    partNumber: ep.partNumber,
    title: ep.title,
    hook: ep.hook,
    ending: ep.ending,
    status: ep.status,
    durationTargetSec: ep.durationTargetSec,
    continuitySnapshotId: ep.continuitySnapshotId,
    scenes: ep.scenes.map(toSceneDto),
  });
}
