/**
 * TikTok-style short-form pacing templates (30 / 45 / 60 seconds).
 * Used by planning duration profile and script time budgeting.
 */

export const SHORT_FORM_TARGETS_SEC = [30, 45, 60] as const;
export type ShortFormTargetSec = (typeof SHORT_FORM_TARGETS_SEC)[number];

export type PacingBeat = {
  id: string;
  label: string;
  /** Approximate fraction of total episode duration */
  durationFraction: number;
};

export type ShortFormPacingTemplate = {
  id: string;
  targetSec: ShortFormTargetSec;
  beats: PacingBeat[];
  /** High-pressure tail (last ~10s) */
  climaxFractionStart: number;
  description: string;
};

/** Default beat ladders for short vertical drama */
export const PACING_TEMPLATES: ShortFormPacingTemplate[] = [
  {
    id: "tiktok-30",
    targetSec: 30,
    description: "Ultra-tight: hook, twist, sting",
    climaxFractionStart: 0.65,
    beats: [
      { id: "hook", label: "Hook / curiosity", durationFraction: 0.12 },
      { id: "setup", label: "Setup", durationFraction: 0.18 },
      { id: "tension", label: "Tension", durationFraction: 0.22 },
      { id: "escalation", label: "Escalation", durationFraction: 0.2 },
      { id: "reveal", label: "Reveal / payoff", durationFraction: 0.18 },
      { id: "sting", label: "Cliffhanger sting", durationFraction: 0.1 },
    ],
  },
  {
    id: "tiktok-45",
    targetSec: 45,
    description: "Standard short: room for one reversal",
    climaxFractionStart: 0.68,
    beats: [
      { id: "hook", label: "Hook", durationFraction: 0.1 },
      { id: "setup", label: "Setup", durationFraction: 0.16 },
      { id: "tension", label: "Tension build", durationFraction: 0.2 },
      { id: "escalation", label: "Escalation", durationFraction: 0.18 },
      { id: "reversal", label: "Reversal", durationFraction: 0.14 },
      { id: "payoff", label: "Payoff", durationFraction: 0.12 },
      { id: "sting", label: "Loop / cliffhanger", durationFraction: 0.1 },
    ],
  },
  {
    id: "tiktok-60",
    targetSec: 60,
    description: "Full minute arc with breathing room",
    climaxFractionStart: 0.7,
    beats: [
      { id: "hook", label: "Hook", durationFraction: 0.08 },
      { id: "setup", label: "Setup", durationFraction: 0.14 },
      { id: "tension", label: "Tension", durationFraction: 0.16 },
      { id: "escalation", label: "Escalation", durationFraction: 0.16 },
      { id: "crisis", label: "Crisis", durationFraction: 0.14 },
      { id: "reveal", label: "Reveal", durationFraction: 0.12 },
      { id: "consequence", label: "Consequence", durationFraction: 0.1 },
      { id: "sting", label: "Cliffhanger", durationFraction: 0.1 },
    ],
  },
];

export function nearestShortFormTarget(sec: number): ShortFormTargetSec {
  let best: ShortFormTargetSec = 60;
  let d = Math.abs(sec - 60);
  for (const t of SHORT_FORM_TARGETS_SEC) {
    const nd = Math.abs(sec - t);
    if (nd < d) {
      d = nd;
      best = t;
    }
  }
  return best;
}

export function getTemplateForDuration(sec: number): ShortFormPacingTemplate {
  const t = nearestShortFormTarget(sec);
  return PACING_TEMPLATES.find((x) => x.targetSec === t) ?? PACING_TEMPLATES[2]!;
}

/**
 * Maps scene index (1-based) to beat id from template, given scene count.
 */
export function beatTypeForSceneIndex(
  template: ShortFormPacingTemplate,
  sceneIndex: number,
  sceneCount: number,
): string {
  if (sceneCount <= 0) return "drama";
  const beats = template.beats;
  const idx = Math.min(beats.length - 1, Math.floor(((sceneIndex - 1) / sceneCount) * beats.length));
  return beats[idx]!.id;
}
