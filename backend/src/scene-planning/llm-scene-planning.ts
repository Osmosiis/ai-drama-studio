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
): Promise<HeuristicScenePlanningResult | null> {
  const key = process.env.OPENAI_API_KEY?.trim();
  if (!key) return null;

  const model =
    process.env.OPENAI_SCENE_PLANNER_MODEL?.trim() ||
    process.env.OPENAI_SCRIPT_MODEL?.trim() ||
    process.env.OPENAI_PLANNING_MODEL?.trim() ||
    "gpt-4o-mini";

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

  const res = await fetch("https://api.openai.com/v1/chat/completions", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${key}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model,
      temperature: 0.5,
      response_format: { type: "json_object" },
      messages: [
        {
          role: "system",
          content:
            "You are a scene planner for vertical drama. Output only valid JSON. Keep prompts concise, continuity-aware, and retry-ready.",
        },
        { role: "user", content: user },
      ],
    }),
  });

  if (!res.ok) {
    const err = await res.text();
    throw new Error(`OpenAI scene planning failed: ${res.status} ${err.slice(0, 500)}`);
  }

  const data = (await res.json()) as {
    choices?: { message?: { content?: string } }[];
  };
  const raw = data.choices?.[0]?.message?.content;
  if (!raw) throw new Error("OpenAI returned empty content");

  let parsed: z.infer<typeof LlmResponseSchema>;
  try {
    parsed = LlmResponseSchema.parse(JSON.parse(raw));
  } catch {
    return null;
  }

  const inputIds = new Set(sceneInputs.map((s) => s.sceneId));
  if (parsed.scenes.length !== sceneInputs.length) return null;
  if (!parsed.scenes.every((s) => inputIds.has(s.sceneId))) return null;

  return {
    scenePatches: parsed.scenes.map((s) => ({
      sceneId: s.sceneId,
      prompt: s.prompt,
      fallbackPrompt: s.fallbackPrompt,
      motionPlan: {
        source: "openai",
        model,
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
        ...(s.motionPlan ?? {}),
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
): Promise<{ result: HeuristicScenePlanningResult; source: "openai" | "heuristic" }> {
  try {
    const llm = await tryLlmScenePlanning(
      project,
      blueprint,
      episodes,
      characters,
      locations,
      seriesState,
    );
    if (llm) return { result: llm, source: "openai" };
  } catch {
    // fall through
  }

  return {
    result: buildHeuristicScenePlanning(
      project,
      blueprint,
      episodes,
      characters,
      locations,
      seriesState,
    ),
    source: "heuristic",
  };
}
