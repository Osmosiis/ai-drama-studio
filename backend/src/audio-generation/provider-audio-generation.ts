import type {
  SpeechGenerationProvider,
  SpeechGenerationRequest,
  SpeechGenerationResult,
} from "../providers/audio-generation.js";

export type AudioFailureClass =
  | "character_drift"
  | "environment_drift"
  | "framing_failure"
  | "low_emotional_clarity"
  | "motion_mismatch";

export type AudioProviderRequest = SpeechGenerationRequest;

export async function generateSceneAudioMix(
  provider: SpeechGenerationProvider,
  req: AudioProviderRequest,
): Promise<SpeechGenerationResult> {
  return provider.generate(req);
}
