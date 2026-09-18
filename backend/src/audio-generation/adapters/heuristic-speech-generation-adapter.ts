import { generateHeuristicAudioPlan } from "../heuristic-audio-generation.js";
import {
  AudioProviderError,
  SPEECH_GENERATION_CAPABILITY,
  type SpeechGenerationProvider,
  type SpeechGenerationRequest,
  type SpeechGenerationResult,
  type SpeechProviderMetadata,
} from "../../providers/audio-generation.js";

export class HeuristicSpeechGenerationAdapter implements SpeechGenerationProvider {
  readonly metadata: SpeechProviderMetadata = {
    identity: {
      capability: SPEECH_GENERATION_CAPABILITY,
      provider: "heuristic",
      model: "local-audio-wave-v1",
    },
    supports: {
      alignment: "none",
      speechMarkup: false,
      multipleSpeakers: true,
      asynchronousJobs: false,
      costMetadata: false,
    },
  };

  validateConfiguration(): void {}

  async generate(request: SpeechGenerationRequest): Promise<SpeechGenerationResult> {
    try {
      const sidecarVoice = (selection: SpeechGenerationRequest["voices"]["narrator"]) => ({
        name: selection.profile.displayName,
        role: selection.profile.role,
        voice: selection.selectedProviderMapping?.providerVoiceId ?? selection.profile.canonicalId,
        ...(selection.selectedProviderMapping?.provider
          ? { provider: selection.selectedProviderMapping.provider }
          : {}),
      });
      const voiceMap = {
        narrator:
          request.voices.narrator.selectedProviderMapping?.providerVoiceId ??
          request.voices.narrator.profile.canonicalId,
        phase12: true,
        characters: request.voices.characters.map(sidecarVoice),
      };
      const out = await generateHeuristicAudioPlan({
        outputRoot: request.outputRoot,
        projectId: request.projectId,
        sceneId: request.scene.id,
        narration: request.text,
        dialogue: request.dialogue,
        sourceLanguage: request.sourceLanguage,
        targetLanguage: request.targetLanguage,
        estimatedDurationSec: request.targetDurationSec ?? 12,
        attempt: request.attempt,
        variant: request.variant,
        voiceMap,
      });
      const durationSec = Math.max(1, Math.round(request.targetDurationSec ?? 12));
      return {
        ...out,
        durationSec,
        timing: { durationSec, alignment: "none" },
        provider: this.metadata.identity.provider,
        model: this.metadata.identity.model,
        voiceIdentity:
          request.voices.narrator.profile.canonicalId,
        generationSource: this.metadata.identity.provider,
        generationModel: this.metadata.identity.model,
        configurationFingerprint: this.metadata.identity.configurationFingerprint,
        provenance: {
          engineVoiceIdentity: request.voices.narrator.profile.canonicalId,
          selectedProviderMapping: request.voices.narrator.selectedProviderMapping ?? null,
          voices: request.voices,
          speechInputs: {
            spokenScript: request.spokenScript ?? null,
            deliveryMarkup: request.deliveryMarkup ?? null,
            emotion: request.emotion ?? null,
            speakingStyle: request.speakingStyle ?? null,
            speakingPace: request.speakingPace ?? null,
            speakingRate: request.speakingRate ?? null,
          },
        },
      };
    } catch (cause) {
      throw new AudioProviderError("Heuristic audio generation failed", "retryable_generation_failure", {
        provider: this.metadata.identity.provider,
        cause,
      });
    }
  }
}