import type { DurationProfile } from "./duration-profile.js";
import type { Project } from "@prisma/client";
import { getTemplateForDuration, beatTypeForSceneIndex } from "../story-performance/pacing-templates.js";
import type { LanguageModelGenerationDescriptor } from "../providers/language-model.js";

export type PlannedEpisodeSeed = {
  partNumber: number;
  title: string;
  hook: string;
  ending: string;
};

export type PlannedSceneSeed = {
  sceneNumber: number;
  beatType: string;
  sceneSummary: string;
};

export type HeuristicPlanResult = {
  summary: string;
  premise: string;
  tone: string;
  dramaticArc: Record<string, unknown>;
  pacingProfile: Record<string, unknown>;
  episodes: { meta: PlannedEpisodeSeed; scenes: PlannedSceneSeed[] }[];
  generation?: LanguageModelGenerationDescriptor;
};

const ARC_BEATS = ["hook", "conflict", "escalation", "twist", "payoff"] as const;

export function buildHeuristicPlan(
  project: Project,
  profile: DurationProfile,
  normalizedStory: string,
): HeuristicPlanResult {
  const excerpt = normalizedStory.slice(0, 400);
  const summary =
    excerpt.length < normalizedStory.length
      ? `${excerpt}…`
      : excerpt;

  const premise = `A vertical drama derived from the user's premise, structured for ${profile.secondsPerPart}s parts and ${profile.scenesPerPart} scenes per beat cadence.`;
  const tone = inferTone(normalizedStory);

  const tiktokTpl = getTemplateForDuration(profile.secondsPerPart);

  const dramaticArc = {
    beats: ARC_BEATS.map((id, i) => ({
      id,
      order: i + 1,
      summary: beatSummary(id, normalizedStory, project.title),
    })),
    platform: profile.platform,
    targetSecondsTotal: profile.secondsPerPart * profile.totalParts,
    pacingTemplateId: tiktokTpl.id,
    shortFormTargetSec: tiktokTpl.targetSec,
  };

  const pacingProfile = {
    mode: project.mode,
    secondsPerPart: profile.secondsPerPart,
    scenesPerPart: profile.scenesPerPart,
    totalParts: profile.totalParts,
    profileLabel: profile.label,
    pacingTemplateId: profile.pacingTemplateId ?? null,
    source: "heuristic" as const,
  };

  const episodes: HeuristicPlanResult["episodes"] = [];
  for (let p = 1; p <= profile.totalParts; p++) {
    const meta: PlannedEpisodeSeed = {
      partNumber: p,
      title:
        profile.totalParts === 1
          ? project.title
          : `${project.title} · Part ${p}`,
      hook: p === 1 ? hookFromStory(normalizedStory) : `After Part ${p - 1}, stakes rise again.`,
      ending:
        p < profile.totalParts
          ? `Cliffhanger: the secret from Part ${p} spills into the next episode.`
          : `Resolution: consequences land; emotional payoff.`,
    };

    const scenes: PlannedSceneSeed[] = [];
    const nScenes = profile.scenesPerPart;
    for (let s = 1; s <= nScenes; s++) {
      const beatType = beatTypeForSceneIndex(tiktokTpl, s, nScenes);
      scenes.push({
        sceneNumber: s,
        beatType,
        sceneSummary: `${beatType}: ${sceneSnippet(normalizedStory, s, nScenes)}`,
      });
    }
    episodes.push({ meta, scenes });
  }

  return {
    summary,
    premise,
    tone,
    dramaticArc,
    pacingProfile,
    episodes,
  };
}

function inferTone(text: string): string {
  const t = text.toLowerCase();
  if (/love|romance|kiss|heart/.test(t)) return "romantic tension";
  if (/revenge|betray|enemy|war/.test(t)) return "dark revenge";
  if (/family|inherit|mother|father/.test(t)) return "family saga";
  if (/village|city|poor|rich/.test(t)) return "class / place drama";
  return "high-stakes emotional drama";
}

function beatSummary(
  id: (typeof ARC_BEATS)[number],
  story: string,
  title: string,
): string {
  const seed = story.slice(0, 80).trim();
  switch (id) {
    case "hook":
      return `Grab attention in the first seconds — anchor ${title} in conflict.`;
    case "conflict":
      return `Surface the core opposition${seed ? `: “${seed}…”` : ""}.`;
    case "escalation":
      return "Raise stakes; time pressure or social exposure.";
    case "twist":
      return "Reveal or reversal the audience did not fully expect.";
    case "payoff":
      return "Emotional or plot consequence lands.";
    default:
      return id;
  }
}

function hookFromStory(story: string): string {
  const first = story.split(/[.!?]/)[0]?.trim();
  if (first && first.length > 12) return first.slice(0, 160);
  return "Something ordinary breaks — the protagonist cannot walk away.";
}

function sceneSnippet(story: string, sceneIndex: number, total: number): string {
  const chunk = Math.floor(story.length / Math.max(total, 1));
  const start = (sceneIndex - 1) * chunk;
  const bit = story.slice(start, start + chunk + 40).trim();
  return bit.length > 12 ? bit.slice(0, 200) : "Advance the beat with dialogue-ready tension.";
}
