import { buildAudioLayerPlan } from "../audio-performance/audio-layer-plan.js";
import { mergeSpeechMarkupIntoAudioPlan } from "../audio-performance/speech-markup.js";
import { initialCheckpoint } from "../lib/pipeline-checkpoint.js";
import { prisma } from "../lib/prisma.js";

export const ONE_SCENE_NARRATION = "Daniel reaches for Zara's hand; after a pause, she holds it.";

/**
 * A single-scene Daniel/Zara project for the smallest live test. The story, cast and narration
 * are fixed, so the pipeline resumes at scene planning (one language-model call).
 */
export async function createOneSceneFixture() {
  const narration = ONE_SCENE_NARRATION;
  const project = await prisma.project.create({
    data: {
      title: "One-scene test: Daniel and Zara",
      sourceStory: `${narration} They have been careful with each other since an argument.`,
      sourceLanguage: "en",
      targetLanguage: "en",
      mode: "short",
      stylePreset: "vertical_drama_default",
      targetDurationSec: 30,
      outputPipeline: "performance_video",
      status: "running",
      providerSelections: {
        planning: "anthropic",
        scenePlanning: "anthropic",
        image: "openai",
        video: "runway",
        narration: "elevenlabs",
      },
      blueprint: {
        create: {
          summary: narration,
          premise: "Two partners reconnect after an argument.",
          tone: "tender",
          dramaticArc: {},
          totalParts: 1,
        },
      },
      characters: {
        create: [
          {
            name: "Daniel",
            role: "partner",
            appearanceTraits: {},
            wardrobeTraits: {},
            personalityTraits: {},
          },
          {
            name: "Zara",
            role: "partner",
            appearanceTraits: {},
            wardrobeTraits: {},
            personalityTraits: {},
          },
        ],
      },
    },
  });

  let audioPlan: Record<string, unknown> = mergeSpeechMarkupIntoAudioPlan({
    mode: "narration_dialogue",
    narration,
    dialogue: [],
    estimatedDurationSec: 5,
    sourceLanguage: "en",
    targetLanguage: "en",
    emotionTag: "tension",
    openingHookLine: narration,
    hookType: "tension",
    hookScore: 0.6,
  });
  const episode = await prisma.episode.create({
    data: {
      projectId: project.id,
      partNumber: 1,
      title: "The pause",
      hook: narration,
      ending: "She holds on.",
      durationTargetSec: 5,
    },
  });
  const scene = await prisma.scene.create({
    data: { episodeId: episode.id, sceneNumber: 1, beatType: "hook", sceneSummary: narration, status: "planned" },
  });
  const layer = buildAudioLayerPlan({ ...scene, audioPlan } as Parameters<typeof buildAudioLayerPlan>[0]);
  audioPlan = {
    ...audioPlan,
    audioLayerPlan: layer,
    soundtrackCue: { id: layer.soundtrackCueId },
    ambientCue: { id: layer.ambientCueId },
  };
  await prisma.scene.update({
    where: { id: scene.id },
    data: {
      prompt: "Daniel and Zara sit close at a kitchen table in warm evening light. He reaches for her hand.",
      fallbackPrompt: "Daniel and Zara at a table, their hands meeting.",
      audioPlan: audioPlan as object,
      subtitlePlan: { language: "en", lines: [narration], subtitleSafe: [narration] },
    },
  });
  const run = await prisma.pipelineRun.create({
    data: {
      projectId: project.id,
      currentStage: "script_generation",
      status: "running",
      checkpoint: {
        ...(initialCheckpoint() as object),
        completedStages: ["intake", "planning", "continuity_setup"],
        inFlight: { stage: "script_generation" },
      },
    },
  });
  return { projectId: project.id, sceneId: scene.id, runId: run.id };
}
