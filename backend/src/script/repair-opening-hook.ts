import { prisma } from "../lib/prisma.js";
import { enhanceScriptPatchesForPhase12 } from "../story-performance/phase12-script-integration.js";
import type { ScriptScenePatch } from "./heuristic-script.js";

function asObj(v: unknown): Record<string, unknown> | null {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

/**
 * Re-applies Phase 12 hook + speech markup to a single opening scene (repair path).
 */
export async function repairOpeningSceneHook(projectId: string, sceneId: string): Promise<void> {
  const project = await prisma.project.findUnique({
    where: { id: projectId },
    include: {
      episodes: {
        orderBy: { partNumber: "asc" },
        include: { scenes: { orderBy: { sceneNumber: "asc" } } },
      },
    },
  });
  if (!project) throw new Error("Project not found");

  const scene = await prisma.scene.findUnique({
    where: { id: sceneId },
    include: { episode: true },
  });
  if (!scene) throw new Error("Scene not found");
  if (scene.sceneNumber !== 1) {
    throw new Error("Hook repair only applies to opening scene (sceneNumber===1)");
  }

  const ep = project.episodes.find((e) => e.id === scene.episodeId);
  if (!ep) throw new Error("Episode not found");

  const patch: ScriptScenePatch = {
    sceneId: scene.id,
    prompt: scene.prompt ?? "",
    fallbackPrompt: scene.fallbackPrompt ?? "",
    audioPlan: asObj(scene.audioPlan) ?? {},
    subtitlePlan: asObj(scene.subtitlePlan) ?? {},
  };

  const [enhanced] = enhanceScriptPatchesForPhase12(project, [ep], [patch]);
  await prisma.scene.update({
    where: { id: sceneId },
    data: {
      audioPlan: enhanced.audioPlan as object,
      subtitlePlan: enhanced.subtitlePlan as object,
    },
  });
}
