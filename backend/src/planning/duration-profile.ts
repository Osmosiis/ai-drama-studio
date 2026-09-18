import type { Project } from "@prisma/client";
import { getTemplateForDuration } from "../story-performance/pacing-templates.js";

export type DurationProfile = {
  totalParts: number;
  secondsPerPart: number;
  scenesPerPart: number;
  platform: "short_form_vertical";
  label: string;
  /** Phase 12 TikTok pacing template id when applicable */
  pacingTemplateId?: string;
};

function clamp(n: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, n));
}

/**
 * Maps output mode + duration targets to part count, pacing, and scene density (TikTok-style defaults).
 */
export function resolveDurationProfile(project: Project): DurationProfile {
  const mode = project.mode;
  const dur = project.targetDurationSec ?? defaultDurationForMode(mode);

  if (mode === "short") {
    const seconds = clamp(dur, 15, 120);
    const tpl = getTemplateForDuration(seconds);
    return {
      totalParts: 1,
      secondsPerPart: tpl.targetSec,
      scenesPerPart: tpl.beats.length,
      platform: "short_form_vertical",
      label: "short",
      pacingTemplateId: tpl.id,
    };
  }

  if (mode === "episode") {
    const seconds = clamp(dur, 45, 300);
    return {
      totalParts: 1,
      secondsPerPart: seconds,
      scenesPerPart: seconds <= 90 ? 6 : 8,
      platform: "short_form_vertical",
      label: "episode",
    };
  }

  // multi_part
  const totalDur = clamp(dur, 120, 3600);
  let totalParts = 3;
  if (project.autoPartsEnabled) {
    totalParts = clamp(Math.round(totalDur / 90), 2, 8);
  } else {
    totalParts = clamp(Math.round(totalDur / 120), 2, 6);
  }
  const secondsPerPart = Math.max(45, Math.floor(totalDur / totalParts));
  return {
    totalParts,
    secondsPerPart,
    scenesPerPart: 5,
    platform: "short_form_vertical",
    label: "multi_part",
  };
}

function defaultDurationForMode(mode: string): number {
  if (mode === "short") return 45;
  if (mode === "episode") return 90;
  return 360;
}
