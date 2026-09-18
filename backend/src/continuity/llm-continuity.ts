import type { Project, StoryBlueprint } from "@prisma/client";
import { z } from "zod";
import { normalizeStoryText } from "../planning/normalize-story.js";
import {
  buildHeuristicContinuity,
  type HeuristicContinuityResult,
} from "./heuristic-continuity.js";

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
): Promise<HeuristicContinuityResult | null> {
  const key = process.env.OPENAI_API_KEY?.trim();
  if (!key) return null;

  const model =
    process.env.OPENAI_CONTINUITY_MODEL?.trim() ||
    process.env.OPENAI_PLANNING_MODEL?.trim() ||
    "gpt-4o-mini";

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
    throw new Error(`OpenAI continuity failed: ${res.status} ${err.slice(0, 500)}`);
  }

  const data = (await res.json()) as {
    choices?: { message?: { content?: string } }[];
  };
  const raw = data.choices?.[0]?.message?.content;
  if (!raw) throw new Error("OpenAI returned empty content");

  let parsed: z.infer<typeof LlmContinuitySchema>;
  try {
    parsed = LlmContinuitySchema.parse(JSON.parse(raw));
  } catch {
    return null;
  }

  const snapshotPayload = {
    phase: "continuity_setup",
    source: "openai",
    model,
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
  };
}

export async function buildContinuityBestEffort(
  project: Project,
  blueprint: StoryBlueprint,
): Promise<{ result: HeuristicContinuityResult; source: "openai" | "heuristic" }> {
  const normalizedStory = normalizeStoryText(project.sourceStory);
  try {
    const llm = await tryLlmContinuity(project, blueprint, normalizedStory);
    if (llm) return { result: llm, source: "openai" };
  } catch {
    // fall through
  }
  return {
    result: buildHeuristicContinuity(project, blueprint),
    source: "heuristic",
  };
}
