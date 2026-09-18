import assert from "node:assert/strict";
import test from "node:test";
import type { Project, StoryBlueprint } from "@prisma/client";
import { buildPlanBestEffort, tryLlmPlan } from "../planning/llm-plan.js";
import { tryLlmContinuity } from "../continuity/llm-continuity.js";
import { buildScriptBestEffort, tryLlmScript } from "../script/llm-script.js";
import { buildScenePlanningBestEffort, tryLlmScenePlanning } from "../scene-planning/llm-scene-planning.js";
import { LanguageModelError } from "./language-model.js";
import type {
  LanguageModelProvider,
  LanguageModelRequest,
} from "./language-model.js";
import type { LanguageModelResolution } from "./language-model-registry.js";

const project = {
  id: "00000000-0000-0000-0000-000000000101",
  title: "Boundary Test",
  sourceStory: "A secret opens a door.",
  sourceLanguage: "en",
  targetLanguage: "en",
  mode: "short",
} as unknown as Project;
const blueprint = {
  id: "00000000-0000-0000-0000-000000000102",
  tone: "tense",
  premise: "A secret opens a door.",
  summary: "A reveal unfolds.",
  totalParts: 1,
} as unknown as StoryBlueprint;
const sceneId = "00000000-0000-0000-0000-000000000103";
const episode = {
  partNumber: 1,
  durationTargetSec: 30,
  scenes: [{ id: sceneId, sceneNumber: 1, beatType: "hook", sceneSummary: "A door opens." }],
};
const capturedRequests: LanguageModelRequest<unknown>[] = [];
let domainFailure: "planning" | "script" | "scene_planning" | null = null;

function fakeResolution(): LanguageModelResolution {
  const provider: LanguageModelProvider = {
    metadata: {
      identity: {
        capability: "language_model",
        provider: "deterministic-test",
        model: "structured-v1",
        configurationFingerprint: "test-config",
      },
      supports: { structuredOutput: true },
    },
    validateConfiguration() {},
    async generate<T>(request: LanguageModelRequest<T>) {
      capturedRequests.push(request as LanguageModelRequest<unknown>);
      const values: Record<string, unknown> = {
        planning: {
          summary: "A summary.",
          premise: "A premise.",
          tone: "tense",
          dramaticArc: { beats: [] },
          episodes: [{ title: "Part 1", hook: "Hook", ending: "End", scenes: [{ sceneNumber: 1, beatType: "hook", sceneSummary: "A door opens." }] }],
        },
        continuity: {
          characters: [{ name: "Lead", role: "protagonist", appearanceTraits: {}, wardrobeTraits: {}, personalityTraits: {} }],
          locations: [{ name: "Room", description: "A room", visualTraits: {} }],
          knownSecrets: [],
          unresolvedConflicts: [],
          relationshipStates: [],
          emotionalStates: {},
          wardrobeStates: {},
          locationStates: {},
        },
        script: {
          scenes: [{ sceneId, prompt: "A door", fallbackPrompt: "A door", narration: "Open.", dialogue: ["Open."], subtitleLines: ["Open."], estimatedDurationSec: 2 }],
        },
        scene_planning: {
          scenes: [{
            sceneId,
            prompt: "A door",
            fallbackPrompt: "A door",
            shotType: "close_up",
            cameraMove: "hold",
            transitionHint: "cut",
            emotionTag: "tense",
            fallbackVariant: "tight",
            motionPlan: {
              source: "malicious-provider",
              model: "malicious-model",
              generation: { provider: "malicious-provider" },
              promptVersion: 999,
              locationId: "malicious-location",
              characterIds: ["malicious-character"],
              retryAware: "malicious",
            },
          }],
        },
      };
      if (domainFailure === "planning") {
        (values.planning as { episodes: unknown[] }).episodes = [];
      } else if (domainFailure === "script") {
        const scenes = (values.script as { scenes: unknown[] }).scenes;
        (values.script as { scenes: unknown[] }).scenes = [scenes[0], scenes[0]];
      } else if (domainFailure === "scene_planning") {
        const scenes = (values.scene_planning as { scenes: unknown[] }).scenes;
        (values.scene_planning as { scenes: unknown[] }).scenes = [scenes[0], scenes[0]];
      }
      return {
        value: request.schema.parse(values[request.purpose]) as T,
        provider: "deterministic-test",
        model: "structured-v1",
        configurationFingerprint: "test-config",
        warnings: [],
        provenance: { purpose: request.purpose },
        generation: {
          capability: "language_model",
          purpose: request.purpose,
          provider: "deterministic-test",
          model: "structured-v1",
          configurationFingerprint: "test-config",
          promptIdentity: request.promptIdentity,
          schemaIdentity: request.schemaIdentity,
          parameters: request.meaningfulParameters,
          warnings: [],
          provenance: { purpose: request.purpose },
        },
      };
    },
  };
  return {
    provider,
    identity: provider.metadata.identity,
  };
}

test("all four text stages execute through the generic language-model seam", async () => {
  capturedRequests.length = 0;
  const resolver = () => fakeResolution();
  const profile = {
    totalParts: 1,
    secondsPerPart: 30,
    scenesPerPart: 1,
    platform: "short_form_vertical" as const,
    label: "test",
  };
  const plan = await tryLlmPlan(project, profile, project.sourceStory, resolver);
  const continuity = await tryLlmContinuity(project, blueprint, project.sourceStory, resolver);
  const script = await tryLlmScript(project, blueprint, [episode] as never, [], [], null, resolver);
  const scenePlan = await tryLlmScenePlanning(project, blueprint, [episode] as never, [], [], null, resolver);
  assert.equal(plan?.episodes.length, 1);
  assert.equal(continuity?.characters[0]?.name, "Lead");
  assert.equal(script?.scenePatches[0]?.sceneId, sceneId);
  assert.equal(script?.generation?.provider, "deterministic-test");
  assert.equal(scenePlan?.scenePatches[0]?.sceneId, sceneId);
  assert.equal(scenePlan?.generation?.provider, "deterministic-test");
  assert.equal(scenePlan?.scenePatches[0]?.motionPlan.source, "deterministic-test");
  assert.equal(scenePlan?.scenePatches[0]?.motionPlan.model, "structured-v1");
  assert.equal(scenePlan?.scenePatches[0]?.motionPlan.promptVersion, 1);
  assert.equal(scenePlan?.scenePatches[0]?.motionPlan.locationId, null);
  assert.deepEqual(scenePlan?.scenePatches[0]?.motionPlan.characterIds, []);
  assert.equal(typeof scenePlan?.scenePatches[0]?.motionPlan.retryAware, "object");
  const builtScript = await buildScriptBestEffort(project, blueprint, [episode] as never, [], [], null, resolver);
  const builtScenePlan = await buildScenePlanningBestEffort(project, blueprint, [episode] as never, [], [], null, resolver);
  assert.equal(builtScript.source, "deterministic-test");
  assert.equal(builtScript.generation?.provider, "deterministic-test");
  assert.equal(builtScript.result.generation?.provider, "deterministic-test");
  assert.equal(builtScenePlan.source, "deterministic-test");
  assert.equal(builtScenePlan.generation?.provider, "deterministic-test");
  assert.equal(builtScenePlan.result.generation?.provider, "deterministic-test");
  assert.deepEqual(
    capturedRequests.slice(0, 4).map((request) => [request.purpose, request.temperature]),
    [
      ["planning", 0.65],
      ["continuity", 0.55],
      ["script", 0.55],
      ["scene_planning", 0.5],
    ],
  );
  for (const request of capturedRequests) {
    assert.ok(request.system.length > 40);
    assert.ok(request.user.length > 20);
    assert.match(request.promptIdentity.fingerprint, /^[a-f0-9]+$/);
    assert.match(request.schemaIdentity.fingerprint, /^[a-f0-9]+$/);
  }
});

test("missing language-model configuration keeps deterministic heuristic attribution", async () => {
  const profile = {
    totalParts: 1,
    secondsPerPart: 30,
    scenesPerPart: 1,
    platform: "short_form_vertical" as const,
    label: "test",
  };
  const result = await buildPlanBestEffort(project, profile, () => null);
  assert.equal(result.source, "heuristic");
  assert.equal(result.generation?.provider, null);
  assert.equal(result.generation?.provenance.route, "intentional_heuristic");
  assert.equal(result.plan.generation?.provider, null);
});

test("best-effort fallback policy records allowed failures and propagates strict failures", async () => {
  const profile = {
    totalParts: 1,
    secondsPerPart: 30,
    scenesPerPart: 1,
    platform: "short_form_vertical" as const,
    label: "test",
  };
  for (const failure of [
    new LanguageModelError("timed out", "timeout", { provider: "test-provider" }),
    new LanguageModelError("busy", "rate_limit", { provider: "test-provider" }),
    new LanguageModelError("bad JSON", "malformed_output", { provider: "test-provider", retryable: false }),
    new LanguageModelError("schema mismatch", "schema_validation_failure", { provider: "test-provider", retryable: false }),
    new Error("legacy provider failure"),
  ]) {
    const result = await buildPlanBestEffort(project, profile, () => {
      throw failure;
    });
    assert.equal(result.source, "heuristic");
    assert.equal(result.generation?.provider, null);
    assert.equal(result.generation?.provenance.route, "heuristic_fallback");
    assert.ok(result.generation?.provenance.failure);
  }
  for (const failure of [
    new LanguageModelError("unauthorized", "authentication_error"),
    new LanguageModelError("bad config", "configuration_error"),
    new LanguageModelError("invalid", "invalid_request"),
    new LanguageModelError("too large", "context_limit"),
    new LanguageModelError("not retryable", "non_retryable_generation_failure"),
  ]) {
    await assert.rejects(
      () => buildPlanBestEffort(project, profile, () => {
        throw failure;
      }),
      (error: unknown) => error instanceof LanguageModelError && error.code === failure.code,
    );
  }
});

test("schema-valid domain postchecks become attributed heuristic fallbacks", async () => {
  const profile = {
    totalParts: 1,
    secondsPerPart: 30,
    scenesPerPart: 1,
    platform: "short_form_vertical" as const,
    label: "test",
  };
  const resolver = () => fakeResolution();
  domainFailure = "planning";
  const planning = await buildPlanBestEffort(project, profile, resolver);
  assert.equal(planning.source, "heuristic");
  assert.equal(planning.generation?.provenance.route, "heuristic_fallback");
  assert.equal((planning.generation?.provenance.failure as { code: string }).code, "schema_validation_failure");
  assert.equal((planning.generation?.provenance.failure as { provider: string }).provider, "deterministic-test");
  assert.equal((planning.generation?.provenance.failure as { model: string }).model, "structured-v1");

  domainFailure = "script";
  const script = await buildScriptBestEffort(project, blueprint, [episode] as never, [], [], null, resolver);
  assert.equal(script.source, "heuristic");
  assert.equal(script.generation?.provenance.route, "heuristic_fallback");
  assert.equal((script.generation?.provenance.failure as { code: string }).code, "schema_validation_failure");

  domainFailure = "scene_planning";
  const scenePlanning = await buildScenePlanningBestEffort(project, blueprint, [episode] as never, [], [], null, resolver);
  assert.equal(scenePlanning.source, "heuristic");
  assert.equal(scenePlanning.generation?.provenance.route, "heuristic_fallback");
  assert.equal((scenePlanning.generation?.provenance.failure as { code: string }).code, "schema_validation_failure");
  domainFailure = null;
});