import { Prisma } from "@prisma/client";
import { prisma } from "../lib/prisma.js";
import { buildContinuityBestEffort } from "./llm-continuity.js";
import type { LanguageModelGenerationDescriptor } from "../providers/language-model.js";
import {
  assertSelectedLanguageModelUsed,
  projectLanguageModelResolver,
} from "../providers/project-language-model-resolver.js";

export type RunContinuityResult = {
  characterCount: number;
  locationCount: number;
  continuitySnapshotId: string;
  seriesStateId: string;
  source: string;
  generation?: LanguageModelGenerationDescriptor;
};

function jsonValue(value: unknown): Prisma.InputJsonValue | typeof Prisma.JsonNull {
  return value === null ? Prisma.JsonNull : (value as Prisma.InputJsonValue);
}

export async function runContinuityForProject(
  projectId: string,
): Promise<RunContinuityResult> {
  const project = await prisma.project.findUnique({
    where: { id: projectId },
    include: { blueprint: true },
  });
  if (!project) throw new Error("Project not found");
  if (!project.blueprint) {
    throw new Error("Story blueprint is required — complete planning first.");
  }

  const { result, source } = await buildContinuityBestEffort(
    project,
    project.blueprint,
    projectLanguageModelResolver(project.providerSelections, project.id),
  );
  assertSelectedLanguageModelUsed(project.providerSelections, "continuity", result.generation);

  const out = await prisma.$transaction(async (tx) => {
    await tx.episode.updateMany({
      where: { projectId },
      data: { continuitySnapshotId: null },
    });
    await tx.continuitySnapshot.deleteMany({ where: { projectId } });
    await tx.character.deleteMany({ where: { projectId } });
    await tx.location.deleteMany({ where: { projectId } });

    for (const c of result.characters) {
      await tx.character.create({
        data: {
          projectId,
          name: c.name,
          role: c.role,
          ageRange: c.ageRange,
          appearanceTraits: jsonValue(c.appearanceTraits),
          wardrobeTraits: jsonValue(c.wardrobeTraits),
          personalityTraits: jsonValue(c.personalityTraits),
          emotionalProfile: jsonValue(c.emotionalProfile),
          voiceProfile: jsonValue(c.voiceProfile),
        },
      });
    }

    for (const loc of result.locations) {
      await tx.location.create({
        data: {
          projectId,
          name: loc.name,
          description: loc.description,
          visualTraits: jsonValue(loc.visualTraits),
          timeOfDayDefaults: jsonValue(loc.timeOfDayDefaults),
          recurringUsage: jsonValue(loc.recurringUsage),
        },
      });
    }

    const snap = await tx.continuitySnapshot.create({
      data: {
        projectId,
        payload: {
          ...result.snapshotPayload,
          characterCount: result.characters.length,
          locationCount: result.locations.length,
        } as object,
      },
    });

    await tx.episode.updateMany({
      where: { projectId },
      data: { continuitySnapshotId: snap.id },
    });

    const ss = await tx.seriesState.upsert({
      where: { projectId },
      create: {
        projectId,
        currentEpisode: 0,
        knownSecrets: jsonValue(result.knownSecrets),
        unresolvedConflicts: jsonValue(result.unresolvedConflicts),
        relationshipStates: jsonValue(result.relationshipStates),
        emotionalStates: jsonValue(result.emotionalStates),
        wardrobeStates: jsonValue(result.wardrobeStates),
        locationStates: jsonValue(result.locationStates),
      },
      update: {
        currentEpisode: 0,
        knownSecrets: jsonValue(result.knownSecrets),
        unresolvedConflicts: jsonValue(result.unresolvedConflicts),
        relationshipStates: jsonValue(result.relationshipStates),
        emotionalStates: jsonValue(result.emotionalStates),
        wardrobeStates: jsonValue(result.wardrobeStates),
        locationStates: jsonValue(result.locationStates),
      },
    });

    return {
      characterCount: result.characters.length,
      locationCount: result.locations.length,
      continuitySnapshotId: snap.id,
      seriesStateId: ss.id,
    };
  });

  return { ...out, source, generation: result.generation };
}
