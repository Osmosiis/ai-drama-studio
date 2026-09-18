import type { ValidationResult } from "@prisma/client";
import type { ValidationFailureType } from "../validation/validate-scene.js";
import type { RepairStage } from "./repair-routing.js";

export type RetryStrategy =
  | "retry_same_stage"
  | "retry_with_fallback_variant"
  | "reroute_upstream_stage"
  | "revalidate_then_escalate"
  | "operator_intervention_required";

export type RetryPolicyDecision = {
  stage: RepairStage;
  failureClass: ValidationFailureType;
  maxAttempts: number;
  fallbackFromAttempt: number | null;
  strategy: RetryStrategy;
  rerouteStage: RepairStage | null;
  operatorInterventionAfterExhaustion: boolean;
};

function checkFailed(v: ValidationResult, key: string): boolean {
  const checks = (v.checks as unknown[] | null) ?? [];
  return checks.some((c) => {
    if (!c || typeof c !== "object") return false;
    const o = c as Record<string, unknown>;
    return o.name === key && o.pass === false;
  });
}

export function inferUpstreamReroute(v: ValidationResult): RepairStage | null {
  if (checkFailed(v, "active_scene_performance_video_ready")) return "performance_generation";
  if (checkFailed(v, "performance_clip_valid")) return "performance_generation";
  if (checkFailed(v, "scene_still_character_reference_coverage")) return "media_generation";
  if (checkFailed(v, "visual_drift_reference_similarity")) return "media_generation";
  if (checkFailed(v, "visual_drift_episode_chain")) return "media_generation";
  if (checkFailed(v, "active_scene_still_ready")) return "media_generation";
  if (checkFailed(v, "active_audio_mix_ready")) return "audio_generation";
  if (checkFailed(v, "active_subtitle_track_ready")) return "subtitle_generation";
  if (checkFailed(v, "scene_mixed_audio_asset_valid")) return "assembly";
  return null;
}

export function decideRetryPolicy(
  stage: RepairStage,
  validation: ValidationResult,
): RetryPolicyDecision {
  if (stage === "performance_generation") {
    return {
      stage,
      failureClass: (validation.failureType ?? "asset_generation_failure") as ValidationFailureType,
      maxAttempts: 3,
      fallbackFromAttempt: 2,
      strategy: "retry_with_fallback_variant",
      rerouteStage: null,
      operatorInterventionAfterExhaustion: true,
    };
  }
  if (stage === "script_generation") {
    return {
      stage,
      failureClass: (validation.failureType ?? "asset_validation_failure") as ValidationFailureType,
      maxAttempts: 2,
      fallbackFromAttempt: 2,
      strategy: "retry_with_fallback_variant",
      rerouteStage: null,
      operatorInterventionAfterExhaustion: true,
    };
  }
  const fc = (validation.failureType ?? "asset_generation_failure") as ValidationFailureType;
  if (fc === "asset_generation_failure") {
    const maxAttempts =
      stage === "media_generation" || (stage as string) === "performance_generation" ? 3 : 2;
    return {
      stage,
      failureClass: fc,
      maxAttempts,
      fallbackFromAttempt: 2,
      strategy: "retry_with_fallback_variant",
      rerouteStage: null,
      operatorInterventionAfterExhaustion: true,
    };
  }
  if (fc === "asset_validation_failure") {
    const fallbackFromAttempt =
      stage === "media_generation" || (stage as string) === "performance_generation" ? 2 : 1;
    return {
      stage,
      failureClass: fc,
      maxAttempts: 2,
      fallbackFromAttempt,
      strategy: "retry_with_fallback_variant",
      rerouteStage: null,
      operatorInterventionAfterExhaustion: true,
    };
  }
  if (fc === "assembly_prerequisite_failure") {
    return {
      stage,
      failureClass: fc,
      maxAttempts: 1,
      fallbackFromAttempt: null,
      strategy: "reroute_upstream_stage",
      rerouteStage: inferUpstreamReroute(validation) ?? "assembly",
      operatorInterventionAfterExhaustion: true,
    };
  }
  return {
    stage,
    failureClass: "final_output_failure",
    maxAttempts: 2,
    fallbackFromAttempt: null,
    strategy: "revalidate_then_escalate",
    rerouteStage: stage === "assembly" ? "assembly" : null,
    operatorInterventionAfterExhaustion: true,
  };
}
