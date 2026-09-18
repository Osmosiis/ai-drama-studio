import type { Project, StoryBlueprint } from "@prisma/client";
import { z } from "zod";
import { normalizeStoryText } from "../planning/normalize-story.js";
import {
  buildHeuristicContinuity,
  type HeuristicContinuityResult,
} from "./heuristic-continuity.js";
import { resolveLanguageModelProvider } from "../providers/language-model-registry.js";
import type { LanguageModelResolver } from "../providers/language-model-registry.js";
import { stageAttemptContext } from "../providers/language-model-stage-identities.js";
import {
  attachLanguageModelAttemptContext,
  type LanguageModelAttemptObserver,
  type LanguageModelAttemptContext,
} from "../providers/language-model.js";
import { attemptContextFromError, decideHeuristicFallback } from "../providers/language-model-fallback-policy.js";

const LlmCharacterSchema = z.object({
  name: z.string(),
  role: z.string(),
  ageRange: z.string().nullable().optional(),
  appearanceTraits: z.record(z.unknown()),
  wardrobeTraits: z.record(z.unknown()),
  personalityTraits: z.record(z.unknown()),
  emotionalProfile: z.record(z.unknown()).nullable().optional(),
  voiceProfile: z.record(z.unknown()).nullable().optional(),
});

const LlmLocationSchema = z.object({
  name: z.string(),
  description: z.string(),
  visualTraits: z.record(z.unknown()),
  timeOfDayDefaults: z.record(z.unknown()).nullable().optional(),
  recurringUsage: z.record(z.unknown()).nullable().optional(),
});

const LlmContinuitySchema = z.object({
  characters: z.array(LlmCharacterSchema).min(1).max(12),
  locations: z.array(LlmLocationSchema).min(1).max(8),
  knownSecrets: z.array(z.unknown()),
  unresolvedConflicts: z.array(z.unknown()),
  relationshipStates: z.array(z.unknown()),
  emotionalStates: z.record(z.unknown()),
  wardrobeStates: z.record(z.unknown()),
  locationStates: z.record(z.unknown()),
});

export async function tryLlmContinuity(
  project: Project,
  blueprint: StoryBlueprint,
  normalizedStory: string,
  resolver: LanguageModelResolver = resolveLanguageModelProvider,
  observeAttempt?: LanguageModelAttemptObserver,
): Promise<HeuristicContinuityResult | null> {
  const system = `You are a continuity producer for vertical short-form drama. Output ONLY valid JSON. Lock character and location bibles for consistent visuals and series memory.`;

  const user = JSON.stringify({
    task: "Extract or invent minimal locked bibles for characters and recurring locations; seed series memory JSON fields.",
    title: project.title,
    mode: project.mode,
    tone: blueprint.tone,
    premise: blueprint.premise,
    summary: blueprint.summary,
    totalParts: blueprint.totalParts,
    story: normalizedStory.slice(0, 12000),
    jsonShape: {
      characters:
        "1–8 entries: name, role, ageRange?, appearanceTraits, wardrobeTraits, personalityTraits, emotionalProfile?, voiceProfile?",
      locations: "1–6 entries with visualTraits etc.",
      knownSecrets: "array of { id, label, revealedInPart }",
      unresolvedConflicts: "array",
      relationshipStates: "array",
      emotionalStates: "object keyed by character name",
      wardrobeStates: "object keyed by character name",
      locationStates: "object keyed by location name",
    },
  });

  const attemptContext = stageAttemptContext("continuity", system, user, { temperature: 0.55 });
  observeAttempt?.(attemptContext);
  const resolution = resolver("continuity");
  if (!resolution) return null;
  const model = resolution.identity.model;
  let generated;
  try {
    generated = await resolution.provider.generate({
    system,
    user,
    schema: LlmContinuitySchema,
    temperature: 0.55,
    model,
    ...attemptContext,
    meaningfulParameters: { temperature: 0.55 },
    });
  } catch (error) {
    throw attachLanguageModelAttemptContext(error, attemptContext);
  }
  const parsed = generated.value;

  const snapshotPayload = {
    phase: "continuity_setup",
    source: generated.provider,
    model: generated.model,
    generation: generated.generation,
    blueprintId: blueprint.id,
    totalParts: blueprint.totalParts,
    characterNames: parsed.characters.map((c) => c.name),
    locationNames: parsed.locations.map((l) => l.name),
  };

  return {
    characters: parsed.characters.map((c) => ({
      name: c.name,
      role: c.role,
      ageRange: c.ageRange ?? null,
      appearanceTraits: c.appearanceTraits,
      wardrobeTraits: c.wardrobeTraits,
      personalityTraits: c.personalityTraits,
      emotionalProfile: c.emotionalProfile ?? null,
      voiceProfile: c.voiceProfile ?? null,
    })),
    locations: parsed.locations.map((l) => ({
      name: l.name,
      description: l.description,
      visualTraits: l.visualTraits,
      timeOfDayDefaults: l.timeOfDayDefaults ?? null,
      recurringUsage: l.recurringUsage ?? null,
    })),
    knownSecrets: parsed.knownSecrets,
    unresolvedConflicts: parsed.unresolvedConflicts,
    relationshipStates: parsed.relationshipStates,
    emotionalStates: parsed.emotionalStates,
    wardrobeStates: parsed.wardrobeStates,
    locationStates: parsed.locationStates,
    snapshotPayload,
    generation: generated.generation,
  };
}

export async function buildContinuityBestEffort(
  project: Project,
  blueprint: StoryBlueprint,
  resolver: LanguageModelResolver = resolveLanguageModelProvider,
): Promise<{ result: HeuristicContinuityResult; source: string; generation?: HeuristicContinuityResult["generation"] }> {
  const normalizedStory = normalizeStoryText(project.sourceStory);
  let attemptContext: LanguageModelAttemptContext | undefined;
  try {
    const llm = await tryLlmContinuity(project, blueprint, normalizedStory, resolver, (context) => {
      attemptContext = context;
    });
    if (llm) return { result: llm, source: llm.generation?.provider ?? "language_model", generation: llm.generation };
  } catch (error) {
    const decision = decideHeuristicFallback(attemptContextFromError(error, attemptContext!), error);
    const result = buildHeuristicContinuity(project, blueprint);
    result.generation = decision.descriptor;
    result.snapshotPayload = { ...result.snapshotPayload, source: "heuristic", model: null, generation: decision.descriptor };
    return { result, source: "heuristic", generation: decision.descriptor };
  }
  const decision = decideHeuristicFallback(attemptContext!, undefined);
  const result = buildHeuristicContinuity(project, blueprint);
  result.generation = decision.descriptor;
  result.snapshotPayload = { ...result.snapshotPayload, source: "heuristic", model: null, generation: decision.descriptor };
  return { result, source: "heuristic", generation: decision.descriptor };
}
