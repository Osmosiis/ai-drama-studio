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
import {
  buildHeuristicScenePlanning,
  type HeuristicScenePlanningResult,
} from "./heuristic-scene-planning.js";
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

const LlmScenePlanSchema = z.object({
  sceneId: z.string().uuid(),
  prompt: z.string(),
  fallbackPrompt: z.string(),
  shotType: z.string(),
  cameraMove: z.string(),
  transitionHint: z.string(),
  emotionTag: z.string(),
  fallbackVariant: z.string(),
  motionPlan: z.record(z.unknown()).optional(),
});

const LlmResponseSchema = z.object({
  scenes: z.array(LlmScenePlanSchema),
});

export async function tryLlmScenePlanning(
  project: Project,
  blueprint: StoryBlueprint,
  episodes: (Episode & { scenes: Scene[] })[],
  characters: Character[],
  locations: Location[],
  seriesState: SeriesState | null,
  resolver: LanguageModelResolver = resolveLanguageModelProvider,
  observeAttempt?: LanguageModelAttemptObserver,
): Promise<HeuristicScenePlanningResult | null> {
  const sceneInputs = episodes.flatMap((ep) =>
    ep.scenes.map((sc) => ({
      sceneId: sc.id,
      partNumber: ep.partNumber,
      sceneNumber: sc.sceneNumber,
      beatType: sc.beatType,
      sceneSummary: sc.sceneSummary,
    })),
  );

  const user = JSON.stringify({
    task: "Scene prompt composer + motion planner",
    title: project.title,
    tone: blueprint.tone,
    sourceLanguage: project.sourceLanguage,
    targetLanguage: project.targetLanguage,
    characters: characters.map((c) => ({ name: c.name, role: c.role })),
    locations: locations.map((l) => ({ name: l.name, description: l.description })),
    continuity: seriesState
      ? {
          knownSecrets: seriesState.knownSecrets,
          unresolvedConflicts: seriesState.unresolvedConflicts,
          relationshipStates: seriesState.relationshipStates,
        }
      : null,
    scenes: sceneInputs.map((s) => {
      const scene = episodes
        .flatMap((ep) => ep.scenes)
        .find((sc) => sc.id === s.sceneId);
      const audio = (scene?.audioPlan ?? null) as Record<string, unknown> | null;
      const subtitle = (scene?.subtitlePlan ?? null) as Record<string, unknown> | null;
      return {
        ...s,
        phase4AudioPlan: audio,
        phase4SubtitlePlan: subtitle,
      };
    }),
    jsonShape: {
      scenes:
        "array with one item per input scene: sceneId, prompt, fallbackPrompt, shotType, cameraMove, transitionHint, emotionTag, fallbackVariant, motionPlan(optional object)",
    },
  });

  const system =
    "You are a scene planner for vertical drama. Output only valid JSON. Keep prompts concise, continuity-aware, and retry-ready.";
  const attemptContext = stageAttemptContext("scene_planning", system, user, { temperature: 0.5 });
  observeAttempt?.(attemptContext);
  const resolution = resolver("scene_planning");
  if (!resolution) return null;
  const model = resolution.identity.model;
  let generated;
  try {
    generated = await resolution.provider.generate({
    system,
    user,
    schema: LlmResponseSchema,
    temperature: 0.5,
    model,
    ...attemptContext,
    meaningfulParameters: { temperature: 0.5 },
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
    throw new LanguageModelError("Scene-planning output scene IDs failed domain validation", "schema_validation_failure", {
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
      motionPlan: {
        ...(s.motionPlan ?? {}),
        source: generated.provider,
        model: generated.model,
        generation: generated.generation,
        shotType: s.shotType,
        cameraMove: s.cameraMove,
        transitionHint: s.transitionHint,
        emotionTag: s.emotionTag,
        fallbackVariant: s.fallbackVariant,
        continuityInjected: !!seriesState,
        locationId: locations[0]?.id ?? null,
        characterIds: characters.map((c) => c.id).slice(0, 4),
        promptVersion: 1,
        retryAware: {
          fallbackVariant: s.fallbackVariant,
          byFailureClass: {
            character_drift: "lock look consistency and move tighter",
            environment_drift: "pin location anchors and reduce background entropy",
            framing_failure: "safe-center framing with less aggressive motion",
            low_emotional_clarity: "increase face-time and reaction pacing",
            motion_mismatch: "simplify camera move and transition",
          },
        },
      },
    })),
  };
}

export async function buildScenePlanningBestEffort(
  project: Project,
  blueprint: StoryBlueprint,
  episodes: (Episode & { scenes: Scene[] })[],
  characters: Character[],
  locations: Location[],
  seriesState: SeriesState | null,
  resolver: LanguageModelResolver = resolveLanguageModelProvider,
): Promise<{ result: HeuristicScenePlanningResult; source: string; generation?: HeuristicScenePlanningResult["generation"] }> {
  let attemptContext: LanguageModelAttemptContext | undefined;
  try {
    const llm = await tryLlmScenePlanning(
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
    const result = buildHeuristicScenePlanning(project, blueprint, episodes, characters, locations, seriesState);
    result.generation = decision.descriptor;
    result.scenePatches = result.scenePatches.map((patch) => ({
      ...patch,
      motionPlan: { ...patch.motionPlan, source: "heuristic", model: null, generation: decision.descriptor },
    }));
    return { result, source: "heuristic", generation: decision.descriptor };
  }
  const decision = decideHeuristicFallback(attemptContext!, undefined);
  const result = buildHeuristicScenePlanning(project, blueprint, episodes, characters, locations, seriesState);
  result.generation = decision.descriptor;
  result.scenePatches = result.scenePatches.map((patch) => ({
    ...patch,
    motionPlan: { ...patch.motionPlan, source: "heuristic", model: null, generation: decision.descriptor },
  }));
  return { result, source: "heuristic", generation: decision.descriptor };
}
