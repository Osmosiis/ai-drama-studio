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
): Promise<HeuristicScriptResult | null> {
  const key = process.env.OPENAI_API_KEY?.trim();
  if (!key) return null;

  const model =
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
      durationTargetSec: ep.durationTargetSec,
    })),
  );
  const participants = characters.map((c) => c.name).slice(0, 3);
  const primaryLocation = locations[0]?.name ?? "primary setting";

  const system =
    "You are a script engine for short-form vertical drama. Output ONLY valid JSON. Keep speech natural, emotionally direct, and mobile-friendly.";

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

  const res = await fetch("https://api.openai.com/v1/chat/completions", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${key}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model,
      temperature: 0.55,
      response_format: { type: "json_object" },
      messages: [
        { role: "system", content: system },
        { role: "user", content: user },
      ],
    }),
  });
  if (!res.ok) {
    const err = await res.text();
    throw new Error(`OpenAI script generation failed: ${res.status} ${err.slice(0, 500)}`);
  }

  const data = (await res.json()) as {
    choices?: { message?: { content?: string } }[];
  };
  const raw = data.choices?.[0]?.message?.content;
  if (!raw) throw new Error("OpenAI returned empty content");

  let parsed: z.infer<typeof LlmScriptSchema>;
  try {
    parsed = LlmScriptSchema.parse(JSON.parse(raw));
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
      audioPlan: {
        source: "openai",
        model,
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
        source: "openai",
        model,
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
): Promise<{ result: HeuristicScriptResult; source: "openai" | "heuristic" }> {
  try {
    const llm = await tryLlmScript(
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
    result: buildHeuristicScript(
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
