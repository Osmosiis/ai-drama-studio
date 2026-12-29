import type { DurationProfile } from "./duration-profile.js";
import type { Project } from "@prisma/client";
import { z } from "zod";
import type { HeuristicPlanResult } from "./heuristic-plan.js";
import { buildHeuristicPlan } from "./heuristic-plan.js";
import { normalizeStoryText } from "./normalize-story.js";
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

const LlmEpisodeSchema = z.object({
  title: z.string(),
  hook: z.string(),
  ending: z.string(),
  scenes: z.array(
    z.object({
      sceneNumber: z.number().int().positive(),
      beatType: z.string(),
      sceneSummary: z.string(),
    }),
  ),
});

const LlmPlanSchema = z.object({
  summary: z.string(),
  premise: z.string(),
  tone: z.string(),
  dramaticArc: z.record(z.unknown()),
  episodes: z.array(LlmEpisodeSchema),
});

/**
 * If a language-model provider is configured, asks it for structured JSON; otherwise returns null.
 */
export async function tryLlmPlan(
  project: Project,
  profile: DurationProfile,
  normalizedStory: string,
  resolver: LanguageModelResolver = resolveLanguageModelProvider,
  observeAttempt?: LanguageModelAttemptObserver,
): Promise<HeuristicPlanResult | null> {
  const totalParts = profile.totalParts;
  const scenesPerPart = profile.scenesPerPart;

  const system = `You are a story producer for vertical short-form drama (TikTok-style). Output ONLY valid JSON matching the schema described. Be concise; hooks must be punchy and at most 8 words.`;

  const user = JSON.stringify({
    task: "Plan episodes and scenes",
    title: project.title,
    mode: project.mode,
    targetSecondsPerPart: profile.secondsPerPart,
    totalParts,
    scenesPerPart,
    story: normalizedStory.slice(0, 12000),
    jsonShape: {
      summary: "string — 2–4 sentences",
      premise: "string",
      tone: "string",
      dramaticArc: "object with beats array (hook, conflict, escalation, twist, payoff) each with id, order, summary",
      episodes: `array of length ${totalParts}; each has title, hook, ending, scenes array length ${scenesPerPart} with sceneNumber 1..${scenesPerPart}, beatType, sceneSummary`,
    },
  });

  const attemptContext = stageAttemptContext("planning", system, user, { temperature: 0.65 });
  observeAttempt?.(attemptContext);
  const resolution = resolver("planning");
  if (!resolution) return null;
  const model = resolution.identity.model;
  let generated;
  try {
    generated = await resolution.provider.generate({
    system,
    user,
    schema: LlmPlanSchema,
    temperature: 0.65,
    model,
    ...attemptContext,
    meaningfulParameters: { temperature: 0.65 },
    });
  } catch (error) {
    throw attachLanguageModelAttemptContext(error, attemptContext);
  }
  const parsed = generated.value;

  if (parsed.episodes.length !== totalParts) {
    throw new LanguageModelError("Planning output episode count failed domain validation", "schema_validation_failure", {
      provider: generated.provider,
      model: generated.model,
      retryable: false,
      attemptContext,
    });
  }

  const episodes: HeuristicPlanResult["episodes"] = [];
  for (let i = 0; i < parsed.episodes.length; i++) {
    const ep = parsed.episodes[i]!;
    const partNumber = i + 1;
    if (ep.scenes.length !== scenesPerPart) {
      throw new LanguageModelError("Planning output scene count failed domain validation", "schema_validation_failure", {
        provider: generated.provider,
        model: generated.model,
        retryable: false,
        attemptContext,
      });
    }
    episodes.push({
      meta: {
        partNumber,
        title: ep.title,
        hook: ep.hook,
        ending: ep.ending,
      },
      scenes: ep.scenes.map((s) => ({
        sceneNumber: s.sceneNumber,
        beatType: s.beatType,
        sceneSummary: s.sceneSummary,
      })),
    });
  }

  const pacingProfile = {
    mode: project.mode,
    secondsPerPart: profile.secondsPerPart,
    scenesPerPart: profile.scenesPerPart,
    totalParts: profile.totalParts,
    profileLabel: profile.label,
    source: generated.provider,
    model: generated.model,
    generation: generated.generation,
  };

  return {
    summary: parsed.summary,
    premise: parsed.premise,
    tone: parsed.tone,
    dramaticArc: {
      ...parsed.dramaticArc,
      platform: profile.platform,
      targetSecondsTotal: profile.secondsPerPart * profile.totalParts,
    },
    pacingProfile,
    episodes,
    generation: generated.generation,
  };
}

/** LLM first, then heuristic — never throws; heuristic always succeeds. */
export async function buildPlanBestEffort(
  project: Project,
  profile: DurationProfile,
  resolver: LanguageModelResolver = resolveLanguageModelProvider,
): Promise<{ plan: HeuristicPlanResult; source: string; generation?: HeuristicPlanResult["generation"] }> {
  const normalizedStory = normalizeStoryText(project.sourceStory);
  let attemptContext: LanguageModelAttemptContext | undefined;
  try {
    const llm = await tryLlmPlan(project, profile, normalizedStory, resolver, (context) => {
      attemptContext = context;
    });
    if (llm) return { plan: llm, source: llm.generation?.provider ?? "language_model", generation: llm.generation };
  } catch (error) {
    const decision = decideHeuristicFallback(
      attemptContextFromError(error, attemptContext!),
      error,
    );
    if (!decision.useHeuristic) throw error;
    const plan = buildHeuristicPlan(project, profile, normalizedStory);
    plan.generation = decision.descriptor;
    plan.pacingProfile = { ...plan.pacingProfile, source: "heuristic", model: null, generation: decision.descriptor };
    return { plan, source: "heuristic", generation: decision.descriptor };
  }
  const plan = buildHeuristicPlan(project, profile, normalizedStory);
  const decision = decideHeuristicFallback(attemptContext!, undefined);
  plan.generation = decision.descriptor;
  plan.pacingProfile = { ...plan.pacingProfile, source: "heuristic", model: null, generation: decision.descriptor };
  return { plan, source: "heuristic", generation: decision.descriptor };
}
