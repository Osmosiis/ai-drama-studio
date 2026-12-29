import { prisma } from "../lib/prisma.js";
import { buildScenePlanningBestEffort } from "./llm-scene-planning.js";
import { validateScenePlanningOrThrow } from "./validate-scene-planning.js";
import type { LanguageModelGenerationDescriptor } from "../providers/language-model.js";
import {
  assertSelectedLanguageModelUsed,
  projectLanguageModelResolver,
} from "../providers/project-language-model-resolver.js";

export type RunScenePlanningResult = {
  sceneCount: number;
  source: string;
  generation?: LanguageModelGenerationDescriptor;
};

export async function runScenePlanningForProject(
  projectId: string,
): Promise<RunScenePlanningResult> {
  const project = await prisma.project.findUnique({
    where: { id: projectId },
    include: {
      blueprint: true,
      characters: true,
      locations: true,
      seriesState: true,
      episodes: {
        orderBy: { partNumber: "asc" },
        include: { scenes: { orderBy: { sceneNumber: "asc" } } },
      },
    },
  });
  if (!project) throw new Error("Project not found");
  if (!project.blueprint) throw new Error("Story blueprint is required — complete planning first.");
  if (!project.episodes.length) throw new Error("No scenes found — complete planning first.");

  const { result, source } = await buildScenePlanningBestEffort(
    project,
    project.blueprint,
    project.episodes,
    project.characters,
    project.locations,
    project.seriesState,
    projectLanguageModelResolver(project.providerSelections, project.id),
  );
  assertSelectedLanguageModelUsed(project.providerSelections, "scene_planning", result.generation);
  validateScenePlanningOrThrow(project.episodes, result.scenePatches);

  const byScene = new Map(result.scenePatches.map((p) => [p.sceneId, p]));

  await prisma.$transaction(async (tx) => {
    for (const ep of project.episodes) {
      for (const sc of ep.scenes) {
        const patch = byScene.get(sc.id);
        if (!patch) continue;
        const previousMotion = (sc.motionPlan ?? null) as Record<string, unknown> | null;
        const previousPromptVersion =
          previousMotion && typeof previousMotion.promptVersion === "number"
            ? previousMotion.promptVersion
            : 0;
        const promptVersion = Math.max(1, previousPromptVersion + 1);
        const previousHistory = Array.isArray(previousMotion?.planningHistory)
          ? previousMotion?.planningHistory
          : [];
        const historyEntry = {
          at: new Date().toISOString(),
          source,
          promptVersion,
          prompt: patch.prompt,
          fallbackPrompt: patch.fallbackPrompt,
          fallbackVariant:
            typeof patch.motionPlan.fallbackVariant === "string"
              ? patch.motionPlan.fallbackVariant
              : "unspecified",
        };
        const motionPlan = {
          ...patch.motionPlan,
          promptVersion,
          planningHistory: [...previousHistory, historyEntry].slice(-8),
          previousPromptVersion,
        };
        await tx.scene.update({
          where: { id: sc.id },
          data: {
            prompt: patch.prompt,
            fallbackPrompt: patch.fallbackPrompt,
            motionPlan: motionPlan as object,
          },
        });
      }
    }
  });

  return { sceneCount: result.scenePatches.length, source, generation: result.generation };
}
