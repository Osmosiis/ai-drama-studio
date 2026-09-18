import type { DurationProfile } from "./duration-profile.js";
import type { Project } from "@prisma/client";
import { z } from "zod";
import type { HeuristicPlanResult } from "./heuristic-plan.js";
import { buildHeuristicPlan } from "./heuristic-plan.js";
import { normalizeStoryText } from "./normalize-story.js";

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
 * If OPENAI_API_KEY is set, asks the model for structured JSON; otherwise returns null (caller uses heuristic).
 */
export async function tryLlmPlan(
  project: Project,
  profile: DurationProfile,
  normalizedStory: string,
): Promise<HeuristicPlanResult | null> {
  const key = process.env.OPENAI_API_KEY?.trim();
  if (!key) return null;

  const model = process.env.OPENAI_PLANNING_MODEL?.trim() || "gpt-4o-mini";
  const totalParts = profile.totalParts;
  const scenesPerPart = profile.scenesPerPart;

  const system = `You are a story producer for vertical short-form drama (TikTok-style). Output ONLY valid JSON matching the schema described. Be concise; hooks must be punchy.`;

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

  const res = await fetch("https://api.openai.com/v1/chat/completions", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${key}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model,
      temperature: 0.65,
      response_format: { type: "json_object" },
      messages: [
        { role: "system", content: system },
        { role: "user", content: user },
      ],
    }),
  });

  if (!res.ok) {
    const err = await res.text();
    throw new Error(`OpenAI planning failed: ${res.status} ${err.slice(0, 500)}`);
  }

  const data = (await res.json()) as {
    choices?: { message?: { content?: string } }[];
  };
  const raw = data.choices?.[0]?.message?.content;
  if (!raw) throw new Error("OpenAI returned empty content");

  let parsed: z.infer<typeof LlmPlanSchema>;
  try {
    parsed = LlmPlanSchema.parse(JSON.parse(raw));
  } catch {
    return null;
  }

  if (parsed.episodes.length !== totalParts) {
    return null;
  }

  const episodes: HeuristicPlanResult["episodes"] = [];
  for (let i = 0; i < parsed.episodes.length; i++) {
    const ep = parsed.episodes[i]!;
    const partNumber = i + 1;
    if (ep.scenes.length !== scenesPerPart) {
      return null;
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
    source: "openai",
    model,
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
  };
}

/** LLM first, then heuristic — never throws; heuristic always succeeds. */
export async function buildPlanBestEffort(
  project: Project,
  profile: DurationProfile,
): Promise<{ plan: HeuristicPlanResult; source: "openai" | "heuristic" }> {
  const normalizedStory = normalizeStoryText(project.sourceStory);
  try {
    const llm = await tryLlmPlan(project, profile, normalizedStory);
    if (llm) return { plan: llm, source: "openai" };
  } catch {
    // fall through
  }
  const plan = buildHeuristicPlan(project, profile, normalizedStory);
  return { plan, source: "heuristic" };
}
