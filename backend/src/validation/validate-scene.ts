import type { Asset, Scene } from "@prisma/client";
import { serverEnv } from "../config/env.js";

export type ValidationFailureType =
  | "asset_generation_failure"
  | "asset_validation_failure"
  | "assembly_prerequisite_failure"
  | "final_output_failure";

export type SceneValidationOutput = {
  ownerType: "scene";
  ownerId: string;
  checks: { name: string; pass: boolean; detail?: string }[];
  score: number;
  passFail: "pass" | "fail";
  failureType: ValidationFailureType | null;
  failureReason: string | null;
  suggestedRepair: string | null;
};

function asObj(v: unknown): Record<string, unknown> | null {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

type VisualAssetType = "scene_still" | "scene_performance_video";

function checkActiveAsset(
  type: VisualAssetType | "audio_mix" | "subtitle_track",
  active: Asset | null,
  latestAny: Asset | null,
) {
  if (!active) {
    if (latestAny?.status === "failed") {
      return {
        pass: false,
        failureType: "asset_generation_failure" as const,
        detail: `${type}: no active asset; latest attempt failed`,
      };
    }
    return {
      pass: false,
      failureType: "assembly_prerequisite_failure" as const,
      detail: `${type}: active asset missing`,
    };
  }
  if (active.status !== "ready") {
    return {
      pass: false,
      failureType: "asset_validation_failure" as const,
      detail: `${type}: active asset status=${active.status}`,
    };
  }
  const m = asObj(active.metadata);
  const hasCore =
    !!m &&
    typeof m.generationSource === "string" &&
    typeof m.generationModel === "string" &&
    typeof m.generationAttempt === "number";
  if (!hasCore) {
    return {
      pass: false,
      failureType: "asset_validation_failure" as const,
      detail: `${type}: metadata incomplete`,
    };
  }
  return { pass: true, failureType: null, detail: `${type}: ready` };
}

/** Phase 13 — optional failing check when enforcement is on and still was generated with unresolved portrait ids. */
function checkSceneStillReferenceCoverage(active: Asset | null) {
  if (!active || active.status !== "ready") {
    return { pass: true, failureType: null as const, detail: "continuity: skipped (no ready still)" };
  }
  const m = asObj(active.metadata);
  if (m?.generationSource !== "openai") {
    return { pass: true, failureType: null as const, detail: "continuity: not openai still" };
  }
  if (!serverEnv.CHARACTER_CONSISTENCY_ENFORCE_COVERAGE) {
    return { pass: true, failureType: null as const, detail: "continuity: enforce coverage off" };
  }
  if (m?.characterConsistencyStatus === "reference_gaps") {
    return {
      pass: false,
      failureType: "asset_validation_failure" as const,
      detail: "scene_still: character portrait reference gaps (CHARACTER_CONSISTENCY_ENFORCE_COVERAGE)",
    };
  }
  return { pass: true, failureType: null as const, detail: "continuity: reference coverage ok" };
}

export function validateScene(
  scene: Scene,
  activeByType: {
    scene_still: Asset | null;
    scene_performance_video: Asset | null;
    audio_mix: Asset | null;
    subtitle_track: Asset | null;
  },
  latestByType: {
    scene_still: Asset | null;
    scene_performance_video: Asset | null;
    audio_mix: Asset | null;
    subtitle_track: Asset | null;
  },
  options: { outputPipeline: "illustrated_cinematic" | "performance_video" },
): SceneValidationOutput {
  const perf = options.outputPipeline === "performance_video";
  const cVisual = perf
    ? checkActiveAsset(
        "scene_performance_video",
        activeByType.scene_performance_video,
        latestByType.scene_performance_video,
      )
    : checkActiveAsset("scene_still", activeByType.scene_still, latestByType.scene_still);
  const c2 = checkActiveAsset("audio_mix", activeByType.audio_mix, latestByType.audio_mix);
  const c3 = checkActiveAsset(
    "subtitle_track",
    activeByType.subtitle_track,
    latestByType.subtitle_track,
  );
  const c4 = perf
    ? { pass: true, failureType: null as const, detail: "continuity: still coverage N/A in performance mode" }
    : checkSceneStillReferenceCoverage(activeByType.scene_still);

  const checks = [
    perf
      ? { name: "active_scene_performance_video_ready", pass: cVisual.pass, detail: cVisual.detail }
      : { name: "active_scene_still_ready", pass: cVisual.pass, detail: cVisual.detail },
    { name: "active_audio_mix_ready", pass: c2.pass, detail: c2.detail },
    { name: "active_subtitle_track_ready", pass: c3.pass, detail: c3.detail },
    { name: "scene_still_character_reference_coverage", pass: c4.pass, detail: c4.detail },
  ];
  const passCount = checks.filter((c) => c.pass).length;
  const score = passCount / checks.length;
  const passFail = score === 1 ? "pass" : "fail";
  const firstFailure =
    [cVisual, c2, c3, c4].find((c) => !c.pass) ?? null;
  const failureType = firstFailure?.failureType ?? null;
  const failureReason = firstFailure?.detail ?? null;

  let suggestedRepair: string | null = null;
  if (failureType === "asset_generation_failure") suggestedRepair = "retry_generation";
  else if (failureType === "asset_validation_failure") suggestedRepair = "repair_invalid_asset";
  else if (failureType === "assembly_prerequisite_failure") suggestedRepair = "generate_missing_prerequisite";

  return {
    ownerType: "scene",
    ownerId: scene.id,
    checks,
    score,
    passFail,
    failureType,
    failureReason,
    suggestedRepair,
  };
}
