import { z } from "zod";

export const CLIP_SPEC_VERSION = "performance-shot-v1";

export const ActionBeatSchema = z.object({
  order: z.number().int().min(0),
  who: z.string(),
  beat: z.string(),
});

export type ActionBeat = z.infer<typeof ActionBeatSchema>;

export const InferredEnvironmentSchema = z.object({
  label: z.string(),
  setting: z.enum(["indoor", "outdoor", "mixed"]),
  density: z.enum(["urban", "rural", "wilderness", "mixed"]),
  timeOfDay: z.string(),
  mood: z.string(),
  visualAnchors: z.array(z.string()),
});

export type InferredEnvironment = z.infer<typeof InferredEnvironmentSchema>;

export const PerformancePlanSchema = z.object({
  clipSpecVersion: z.string(),
  targetDurationSec: z.number().positive(),
  castInScene: z.array(z.string()),
  actionBeats: z.array(ActionBeatSchema),
  cameraBeat: z.string(),
  environmentFingerprint: z.string(),
  speakingMode: z.enum(["narration_first", "full_speaking"]),
  dialogueLines: z.array(
    z.object({
      speaker: z.string(),
      line: z.string(),
      approximateSec: z.number().optional(),
    }),
  ),
  performancePrompt: z.string(),
  inferredEnvironment: InferredEnvironmentSchema.optional(),
});

export type PerformancePlan = z.infer<typeof PerformancePlanSchema>;

export function parsePerformancePlan(raw: unknown): PerformancePlan | null {
  const r = PerformancePlanSchema.safeParse(raw);
  return r.success ? r.data : null;
}
