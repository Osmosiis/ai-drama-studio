import { prisma } from "../lib/prisma.js";
import { enhanceScriptPatchesForPhase12 } from "../story-performance/phase12-script-integration.js";
import { buildScriptBestEffort } from "./llm-script.js";
import type { LanguageModelGenerationDescriptor } from "../providers/language-model.js";
import {
  assertSelectedLanguageModelUsed,
  projectLanguageModelResolver,
} from "../providers/project-language-model-resolver.js";

export type RunScriptResult = {
  sceneCount: number;
  source: string;
  generation?: LanguageModelGenerationDescriptor;
};

export async function runScriptForProject(projectId: string): Promise<RunScriptResult> {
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
  if (!project.blueprint) {
    throw new Error("Story blueprint is required — complete planning first.");
  }
  if (project.episodes.length === 0) {
    throw new Error("No episodes found — run planning first.");
  }

  const { result, source } = await buildScriptBestEffort(
    project,
    project.blueprint,
    project.episodes,
    project.characters,
    project.locations,
    project.seriesState,
    projectLanguageModelResolver(project.providerSelections, project.id),
  );
  assertSelectedLanguageModelUsed(project.providerSelections, "script", result.generation);

  const phase12Patches = enhanceScriptPatchesForPhase12(
    project,
    project.episodes,
    result.scenePatches,
  );

  const byScene = new Map(phase12Patches.map((p) => [p.sceneId, p]));
  await prisma.$transaction(async (tx) => {
    for (const ep of project.episodes) {
      for (const sc of ep.scenes) {
        const patch = byScene.get(sc.id);
        if (!patch) continue;
        await tx.scene.update({
          where: { id: sc.id },
          data: {
            prompt: patch.prompt,
            fallbackPrompt: patch.fallbackPrompt,
            audioPlan: patch.audioPlan as object,
            subtitlePlan: patch.subtitlePlan as object,
            status: "planned",
          },
        });
      }
    }
  });

  return {
    sceneCount: result.scenePatches.length,
    source,
    generation: result.generation,
  };
}
