import type {
  Character,
  Episode,
  Location,
  Project,
  Scene,
  SeriesState,
  StoryBlueprint,
} from "@prisma/client";
import { z } from "zod";
import { normalizeStoryText } from "../planning/normalize-story.js";
import {
  buildHeuristicScript,
  type HeuristicScriptResult,
} from "./heuristic-script.js";
import { resolveLanguageModelProvider } from "../providers/language-model-registry.js";
import type { LanguageModelResolver } from "../providers/language-model-registry.js";
import { stageAttemptContext } from "../providers/language-model-stage-identities.js";
import {
  attachLanguageModelAttemptContext,
  LanguageModelError,
  type LanguageModelAttemptObserver,
  type LanguageModelAttemptContext,
} from "../providers/language-model.js";
import { attemptContextFromError, decideHeuristicFallback } from "../providers/language-model-fallback-policy.js";

const LlmSceneSchema = z.object({
  sceneId: z.string().uuid(),
  prompt: z.string(),
  fallbackPrompt: z.string(),
  narration: z.string(),
  dialogue: z.array(z.string()).min(1).max(8),
  subtitleLines: z.array(z.string()).min(1).max(8),
  estimatedDurationSec: z.number().int().positive(),
});

const LlmScriptSchema = z.object({
  scenes: z.array(LlmSceneSchema),
});

export async function tryLlmScript(
  project: Project,
  blueprint: StoryBlueprint,
  episodes: (Episode & { scenes: Scene[] })[],
  characters: Character[],
  locations: Location[],
  seriesState: SeriesState | null,
  resolver: LanguageModelResolver = resolveLanguageModelProvider,
  observeAttempt?: LanguageModelAttemptObserver,
): Promise<HeuristicScriptResult | null> {
  const sceneInputs = episodes.flatMap((ep) =>
    ep.scenes.map((sc) => ({
      sceneId: sc.id,
      partNumber: ep.partNumber,
      sceneNumber: sc.sceneNumber,
      beatType: sc.beatType,
      sceneSummary: sc.sceneSummary,
      durationTargetSec: ep.durationTargetSec,
      sceneDurationSec: Math.round((ep.durationTargetSec ?? 30) / ep.scenes.length),
      // About 2.2 spoken words per second. Scene 1 also speaks the opening hook.
      maxNarrationWords: Math.max(
        4,
        Math.floor(((ep.durationTargetSec ?? 30) / ep.scenes.length) * (sc.sceneNumber === 1 ? 1.1 : 2.2)),
      ),
    })),
  );
  const participants = characters.map((c) => c.name).slice(0, 3);
  const primaryLocation = locations[0]?.name ?? "primary setting";

  const system =
    "You are a script engine for short-form vertical drama. Output ONLY valid JSON. Keep speech natural, emotionally direct, and mobile-friendly. Each narration must fit its scene: stay within maxNarrationWords and set estimatedDurationSec close to sceneDurationSec.";

  const user = JSON.stringify({
    title: project.title,
    sourceLanguage: project.sourceLanguage,
    targetLanguage: project.targetLanguage,
    mode: project.mode,
    tone: blueprint.tone,
    premise: blueprint.premise,
    summary: blueprint.summary,
    story: normalizeStoryText(project.sourceStory).slice(0, 10000),
    characters: characters.map((c) => ({ name: c.name, role: c.role })),
    locations: locations.map((l) => ({ name: l.name, description: l.description })),
    seriesState: seriesState
      ? {
          knownSecrets: seriesState.knownSecrets,
          unresolvedConflicts: seriesState.unresolvedConflicts,
          relationshipStates: seriesState.relationshipStates,
        }
      : null,
    scenes: sceneInputs,
    jsonShape: {
      scenes:
        "array with one item per input scene: sceneId, prompt, fallbackPrompt, narration, dialogue[], subtitleLines[], estimatedDurationSec",
    },
  });

  const attemptContext = stageAttemptContext("script", system, user, { temperature: 0.55 });
  observeAttempt?.(attemptContext);
  const resolution = resolver("script");
  if (!resolution) return null;
  const model = resolution.identity.model;
  let generated;
  try {
    generated = await resolution.provider.generate({
    system,
    user,
    schema: LlmScriptSchema,
    temperature: 0.55,
    model,
    ...attemptContext,
    meaningfulParameters: { temperature: 0.55 },
    });
  } catch (error) {
    throw attachLanguageModelAttemptContext(error, attemptContext);
  }
  const parsed = generated.value;

  const inputIds = new Set(sceneInputs.map((s) => s.sceneId));
  if (
    parsed.scenes.length !== sceneInputs.length ||
    !parsed.scenes.every((s) => inputIds.has(s.sceneId)) ||
    new Set(parsed.scenes.map((s) => s.sceneId)).size !== parsed.scenes.length
  ) {
    throw new LanguageModelError("Script output scene IDs failed domain validation", "schema_validation_failure", {
      provider: generated.provider,
      model: generated.model,
      retryable: false,
      attemptContext,
    });
  }

  return {
    generation: generated.generation,
    scenePatches: parsed.scenes.map((s) => ({
      sceneId: s.sceneId,
      prompt: s.prompt,
      fallbackPrompt: s.fallbackPrompt,
      audioPlan: {
        source: generated.provider,
        model: generated.model,
        generation: generated.generation,
        mode: "narration_dialogue",
        sourceLanguage: project.sourceLanguage,
        targetLanguage: project.targetLanguage,
        narration: s.narration,
        dialogue: s.dialogue,
        estimatedDurationSec: s.estimatedDurationSec,
        participants,
        location: primaryLocation,
        continuityShaped: !!seriesState,
      },
      subtitlePlan: {
        source: generated.provider,
        model: generated.model,
        generation: generated.generation,
        language: project.targetLanguage,
        lines: s.subtitleLines,
        adaptationNotes:
          project.sourceLanguage === project.targetLanguage
            ? "Speech-optimized monolingual adaptation."
            : `Localized from ${project.sourceLanguage} to ${project.targetLanguage} for spoken naturalness.`,
      },
    })),
  };
}

export async function buildScriptBestEffort(
  project: Project,
  blueprint: StoryBlueprint,
  episodes: (Episode & { scenes: Scene[] })[],
  characters: Character[],
  locations: Location[],
  seriesState: SeriesState | null,
  resolver: LanguageModelResolver = resolveLanguageModelProvider,
): Promise<{ result: HeuristicScriptResult; source: string; generation?: HeuristicScriptResult["generation"] }> {
  let attemptContext: LanguageModelAttemptContext | undefined;
  try {
    const llm = await tryLlmScript(
      project,
      blueprint,
      episodes,
      characters,
      locations,
      seriesState,
      resolver,
      (context) => {
        attemptContext = context;
      },
    );
    if (llm) return { result: llm, source: llm.generation?.provider ?? "language_model", generation: llm.generation };
  } catch (error) {
    const decision = decideHeuristicFallback(attemptContextFromError(error, attemptContext!), error);
    const result = buildHeuristicScript(project, blueprint, episodes, characters, locations, seriesState);
    result.generation = decision.descriptor;
    result.scenePatches = result.scenePatches.map((patch) => ({
      ...patch,
      audioPlan: { ...patch.audioPlan, source: "heuristic", model: null, generation: decision.descriptor },
      subtitlePlan: { ...patch.subtitlePlan, source: "heuristic", model: null, generation: decision.descriptor },
    }));
    return { result, source: "heuristic", generation: decision.descriptor };
  }
  const decision = decideHeuristicFallback(attemptContext!, undefined);
  const result = buildHeuristicScript(project, blueprint, episodes, characters, locations, seriesState);
  result.generation = decision.descriptor;
  result.scenePatches = result.scenePatches.map((patch) => ({
    ...patch,
    audioPlan: { ...patch.audioPlan, source: "heuristic", model: null, generation: decision.descriptor },
    subtitlePlan: { ...patch.subtitlePlan, source: "heuristic", model: null, generation: decision.descriptor },
  }));
  return { result, source: "heuristic", generation: decision.descriptor };
}
