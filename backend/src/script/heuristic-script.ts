import type {
  Character,
  Episode,
  Location,
  Project,
  Scene,
  SeriesState,
  StoryBlueprint,
} from "@prisma/client";
import { normalizeStoryText } from "../planning/normalize-story.js";
import type { LanguageModelGenerationDescriptor } from "../providers/language-model.js";

export type ScriptScenePatch = {
  sceneId: string;
  prompt: string;
  fallbackPrompt: string;
  audioPlan: Record<string, unknown>;
  subtitlePlan: Record<string, unknown>;
};

export type HeuristicScriptResult = {
  scenePatches: ScriptScenePatch[];
  generation?: LanguageModelGenerationDescriptor;
};

function estimateDurationPerScene(
  targetDurationSec: number | null,
  sceneCount: number,
): number {
  const total = targetDurationSec && targetDurationSec > 0 ? targetDurationSec : 60;
  return Math.max(4, Math.round(total / Math.max(sceneCount, 1)));
}

function teaser(text: string, maxLen: number): string {
  const t = normalizeStoryText(text);
  return t.length <= maxLen ? t : `${t.slice(0, maxLen - 1)}…`;
}

export function buildHeuristicScript(
  project: Project,
  blueprint: StoryBlueprint,
  episodes: (Episode & { scenes: Scene[] })[],
  characters: Character[],
  locations: Location[],
  seriesState: SeriesState | null,
): HeuristicScriptResult {
  normalizeStoryText(project.sourceStory);
  const charNames = characters.map((c) => c.name).slice(0, 3);
  const leadNames = charNames.length ? charNames.join(", ") : "the lead cast";
  const mainLocation = locations[0]?.name ?? "the primary setting";
  const sourceLang = project.sourceLanguage;
  const targetLang = project.targetLanguage;
  const memoryHint = seriesState
    ? `Carry continuity from known secrets and unresolved conflicts.`
    : `Use the blueprint as continuity baseline.`;

  const patches: ScriptScenePatch[] = [];
  for (const ep of episodes) {
    const secPerScene = estimateDurationPerScene(ep.durationTargetSec, ep.scenes.length);
    for (const sc of ep.scenes) {
      const beat = sc.beatType ?? "drama";
      const summary = sc.sceneSummary ?? `Part ${ep.partNumber} scene ${sc.sceneNumber}.`;
      const narration = teaser(
        `${summary} Emotional tone: ${blueprint.tone}. Keep vertical-drama rhythm.`,
        210,
      );
      const dialogue = [
        `${charNames[0] ?? "Lead"}: I can't ignore this anymore.`,
        `${charNames[1] ?? "Counterpart"}: Then prove it before everything collapses.`,
      ];

      const prompt = [
        `Vertical 9:16 cinematic drama still.`,
        `Part ${ep.partNumber}, Scene ${sc.sceneNumber}, beat=${beat}.`,
        `Characters: ${leadNames}.`,
        `Location: ${mainLocation}.`,
        `Mood: ${blueprint.tone}.`,
        `Scene summary: ${summary}.`,
      ].join(" ");

      const fallbackPrompt = [
        `Vertical 9:16 close-up drama frame.`,
        `Focus on emotional reaction, simplified composition, same cast and wardrobe continuity.`,
        `Scene: ${summary}.`,
      ].join(" ");

      patches.push({
        sceneId: sc.id,
        prompt,
        fallbackPrompt,
        audioPlan: {
          source: "heuristic",
          mode: "narration_dialogue",
          sourceLanguage: sourceLang,
          targetLanguage: targetLang,
          narration,
          dialogue,
          estimatedDurationSec: secPerScene,
          participants: charNames,
          location: mainLocation,
          continuityShaped: !!seriesState,
          voiceCastingHint: {
            narrator: "stable narrator voice",
            characters: charNames,
          },
          continuity: memoryHint,
        },
        subtitlePlan: {
          source: "heuristic",
          language: targetLang,
          style: "short-line captions for mobile",
          segments: [
            { startSec: 0, endSec: Math.max(2, secPerScene - 2), text: narration },
            { startSec: Math.max(2, secPerScene - 2), endSec: secPerScene, text: dialogue[0] },
          ],
          adaptationNotes:
            sourceLang === targetLang
              ? "Monolingual script; tighten for speech delivery."
              : `Localized from ${sourceLang} to ${targetLang}; prioritize emotional naturalness over literal translation.`,
        },
      });
    }
  }

  return { scenePatches: patches };
}
