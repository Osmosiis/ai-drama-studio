import { prisma } from "../lib/prisma.js";
import { buildContinuityBestEffort } from "./llm-continuity.js";

export type RunContinuityResult = {
  characterCount: number;
  locationCount: number;
  continuitySnapshotId: string;
  seriesStateId: string;
  source: "openai" | "heuristic";
};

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
  );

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
          appearanceTraits: c.appearanceTraits,
          wardrobeTraits: c.wardrobeTraits,
          personalityTraits: c.personalityTraits,
          emotionalProfile: c.emotionalProfile,
          voiceProfile: c.voiceProfile,
        },
      });
    }

    for (const loc of result.locations) {
      await tx.location.create({
        data: {
          projectId,
          name: loc.name,
          description: loc.description,
          visualTraits: loc.visualTraits,
          timeOfDayDefaults: loc.timeOfDayDefaults,
          recurringUsage: loc.recurringUsage,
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
        knownSecrets: result.knownSecrets,
        unresolvedConflicts: result.unresolvedConflicts,
        relationshipStates: result.relationshipStates,
        emotionalStates: result.emotionalStates,
        wardrobeStates: result.wardrobeStates,
        locationStates: result.locationStates,
      },
      update: {
        currentEpisode: 0,
        knownSecrets: result.knownSecrets,
        unresolvedConflicts: result.unresolvedConflicts,
        relationshipStates: result.relationshipStates,
        emotionalStates: result.emotionalStates,
        wardrobeStates: result.wardrobeStates,
        locationStates: result.locationStates,
      },
    });

    return {
      characterCount: result.characters.length,
      locationCount: result.locations.length,
      continuitySnapshotId: snap.id,
      seriesStateId: ss.id,
    };
  });

  return { ...out, source };
}
