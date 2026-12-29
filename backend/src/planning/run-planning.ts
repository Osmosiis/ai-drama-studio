import { prisma } from "../lib/prisma.js";
import { resolveDurationProfile } from "./duration-profile.js";
import { buildPlanBestEffort } from "./llm-plan.js";
import { validateIntakeStory } from "./normalize-story.js";
import type { LanguageModelGenerationDescriptor } from "../providers/language-model.js";
import {
  assertSelectedLanguageModelUsed,
  projectLanguageModelResolver,
} from "../providers/project-language-model-resolver.js";

export type RunPlanningResult = {
  blueprintId: string;
  episodeCount: number;
  sceneCount: number;
  source: string;
  generation?: LanguageModelGenerationDescriptor;
};

export async function runPlanningForProject(projectId: string): Promise<RunPlanningResult> {
  const project = await prisma.project.findUnique({ where: { id: projectId } });
  if (!project) throw new Error("Project not found");

  const v = validateIntakeStory(project.sourceStory);
  if (!v.ok) throw new Error(v.reason);

  const profile = resolveDurationProfile(project);
  const { plan, source } = await buildPlanBestEffort(
    project,
    profile,
    projectLanguageModelResolver(project.providerSelections, project.id),
  );
  assertSelectedLanguageModelUsed(project.providerSelections, "planning", plan.generation);

  const result = await prisma.$transaction(async (tx) => {
    const existingEpisodes = await tx.episode.findMany({
      where: { projectId },
      select: { id: true },
    });
    const epIds = existingEpisodes.map((e) => e.id);
    if (epIds.length) {
      await tx.scene.deleteMany({ where: { episodeId: { in: epIds } } });
      await tx.episode.deleteMany({ where: { projectId } });
    }
    await tx.storyBlueprint.deleteMany({ where: { projectId } });

    const bp = await tx.storyBlueprint.create({
      data: {
        projectId,
        summary: plan.summary,
        premise: plan.premise,
        tone: plan.tone,
        dramaticArc: plan.dramaticArc as object,
        totalParts: profile.totalParts,
        pacingProfile: plan.pacingProfile as object,
      },
    });

    let sceneCount = 0;
    for (const { meta, scenes } of plan.episodes) {
      const ep = await tx.episode.create({
        data: {
          projectId,
          partNumber: meta.partNumber,
          title: meta.title,
          hook: meta.hook,
          ending: meta.ending,
          status: "pending",
          durationTargetSec: profile.secondsPerPart,
        },
      });
      for (const s of scenes) {
        await tx.scene.create({
          data: {
            episodeId: ep.id,
            sceneNumber: s.sceneNumber,
            beatType: s.beatType,
            sceneSummary: s.sceneSummary,
            status: "planned",
          },
        });
        sceneCount += 1;
      }
    }

    return {
      blueprintId: bp.id,
      episodeCount: plan.episodes.length,
      sceneCount,
    };
  });

  return { ...result, source, generation: plan.generation };
}
