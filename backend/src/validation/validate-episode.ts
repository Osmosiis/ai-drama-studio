import type { Asset, Episode } from "@prisma/client";
import type { ValidationFailureType } from "./validate-scene.js";

export type EpisodeValidationOutput = {
  ownerType: "episode";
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

export function validateEpisode(
  episode: Episode,
  finalOutput: Asset | null,
): EpisodeValidationOutput {
  const checks: { name: string; pass: boolean; detail?: string }[] = [];
  if (!finalOutput) {
    checks.push({
      name: "final_output_exists",
      pass: false,
      detail: "No final output asset for episode",
    });
  } else {
    checks.push({
      name: "final_output_exists",
      pass: true,
      detail: `version=${finalOutput.version}`,
    });
    checks.push({
      name: "final_output_ready",
      pass: finalOutput.status === "ready",
      detail: `status=${finalOutput.status}`,
    });
    const m = asObj(finalOutput.metadata);
    checks.push({
      name: "final_output_metadata_complete",
      pass:
        !!m &&
        typeof m.generationSource === "string" &&
        typeof m.generationModel === "string",
      detail: "expects generation source/model",
    });
  }

  const passCount = checks.filter((c) => c.pass).length;
  const score = checks.length ? passCount / checks.length : 0;
  const passFail = score === 1 ? "pass" : "fail";
  const first = checks.find((c) => !c.pass) ?? null;
  const failureType: ValidationFailureType | null = first
    ? first.name === "final_output_exists"
      ? "assembly_prerequisite_failure"
      : "final_output_failure"
    : null;
  const failureReason = first?.detail ?? null;
  const suggestedRepair =
    failureType === "assembly_prerequisite_failure"
      ? "rerun_assembly"
      : failureType === "final_output_failure"
        ? "repair_final_output"
        : null;

  return {
    ownerType: "episode",
    ownerId: episode.id,
    checks,
    score,
    passFail,
    failureType,
    failureReason,
    suggestedRepair,
  };
}
