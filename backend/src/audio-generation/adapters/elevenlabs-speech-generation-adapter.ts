import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { mkdir, stat, unlink, writeFile } from "node:fs/promises";
import { relative, resolve } from "node:path";
import { promisify } from "node:util";
import { assetRootAbsolutePath, isPaidProviderGenerationEnabled, serverEnv } from "../../config/env.js";
import { stableHash } from "../../lib/cache-key.js";
import {
  AudioProviderError,
  normalizeAudioProviderError,
  SPEECH_GENERATION_CAPABILITY,
  type SpeechGenerationProvider,
  type SpeechGenerationRequest,
  type SpeechGenerationResult,
  type SpeechProviderMetadata,
} from "../../providers/audio-generation.js";

const execFileAsync = promisify(execFile);
type FetchLike = typeof fetch;

export class ElevenLabsSpeechGenerationAdapter implements SpeechGenerationProvider {
  readonly metadata: SpeechProviderMetadata;
  private readonly apiKey: string | undefined;
  private readonly defaultVoiceId: string | undefined;
  private readonly model: string;
  private readonly fetchImpl: FetchLike;
  private readonly convertAudio: (mp3Path: string, wavPath: string) => Promise<number>;

  constructor(
    config: {
      apiKey?: string;
      voiceId?: string;
      model?: string;
      fetchImpl?: FetchLike;
      convertAudio?: (mp3Path: string, wavPath: string) => Promise<number>;
    } = {},
  ) {
    this.apiKey = config.apiKey ?? serverEnv.ELEVENLABS_API_KEY;
    this.defaultVoiceId = config.voiceId ?? serverEnv.ELEVENLABS_VOICE_ID;
    this.model = config.model?.trim() || serverEnv.ELEVENLABS_MODEL;
    this.fetchImpl = config.fetchImpl ?? fetch;
    this.convertAudio =
      config.convertAudio ??
      (async (mp3Path, wavPath) => {
        await execFileAsync(
          "ffmpeg",
          [
            "-hide_banner",
            "-loglevel",
            "error",
            "-y",
            "-i",
            mp3Path,
            "-ar",
            "48000",
            "-ac",
            "1",
            "-c:a",
            "pcm_s16le",
            wavPath,
          ],
          { maxBuffer: 10 * 1024 * 1024 },
        );
        const probe = await execFileAsync(
          "ffprobe",
          ["-v", "error", "-show_entries", "format=duration", "-of", "default=noprint_wrappers=1:nokey=1", wavPath],
          { maxBuffer: 1024 * 1024 },
        );
        const durationSec = Number.parseFloat(probe.stdout.trim());
        return Number.isFinite(durationSec) ? durationSec : 0;
      });
    this.metadata = {
      identity: {
        capability: SPEECH_GENERATION_CAPABILITY,
        provider: "elevenlabs",
        model: this.model,
        configurationFingerprint: stableHash({
          endpoint: "https://api.elevenlabs.io/v1/text-to-speech",
          model: this.model,
          voiceId: this.defaultVoiceId ?? null,
        }),
      },
      supports: {
        alignment: "none",
        speechMarkup: false,
        multipleSpeakers: false,
        asynchronousJobs: false,
        costMetadata: false,
      },
    };
  }

  validateConfiguration(): void {
    if (!isPaidProviderGenerationEnabled()) {
      throw new AudioProviderError(
        "Paid provider calls are disabled until a concrete test and spend limit are authorized",
        "configuration_error",
        { provider: "elevenlabs", retryable: false },
      );
    }
    if (!this.apiKey?.trim()) {
      throw new AudioProviderError("ELEVENLABS_API_KEY is required for narration", "configuration_error", {
        provider: "elevenlabs",
        retryable: false,
      });
    }
  }

  async generate(request: SpeechGenerationRequest): Promise<SpeechGenerationResult> {
    this.validateConfiguration();
    const mapping = request.voices.narrator.selectedProviderMapping;
    const voiceId =
      mapping?.provider === "elevenlabs" ? mapping.providerVoiceId.trim() : this.defaultVoiceId?.trim();
    if (!voiceId) {
      throw new AudioProviderError(
        "Set ELEVENLABS_VOICE_ID or select an ElevenLabs narrator voice",
        "configuration_error",
        { provider: "elevenlabs", retryable: false },
      );
    }
    const text = (request.spokenScript ?? request.text).trim();
    if (!text) {
      throw new AudioProviderError("Narration text is empty", "invalid_request", {
        provider: "elevenlabs",
        retryable: false,
      });
    }

    const response = await this.fetchImpl(
      `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voiceId)}?output_format=mp3_44100_128`,
      {
        method: "POST",
        headers: {
          "xi-api-key": this.apiKey!.trim(),
          "content-type": "application/json",
          accept: "audio/mpeg",
        },
        body: JSON.stringify({
          text,
          model_id: this.model,
          ...(request.targetLanguage && request.targetLanguage !== "auto" && !this.model.includes("multilingual_v2")
            ? { language_code: request.targetLanguage.slice(0, 2).toLowerCase() }
            : {}),
        }),
      },
    ).catch((cause) => {
      throw normalizeAudioProviderError(cause, "elevenlabs");
    });
    if (!response.ok) {
      const details = (await response.text()).slice(0, 500);
      throw normalizeAudioProviderError(
        new Error(`ElevenLabs speech request failed: ${response.status} ${details}`),
        "elevenlabs",
      );
    }

    const outputRoot = request.outputRoot || assetRootAbsolutePath();
    const dir = resolve(outputRoot, request.projectId, "audio-mix");
    await mkdir(dir, { recursive: true });
    const suffix = `${request.scene.id}-a${request.attempt}-${request.variant}-${randomUUID()}`;
    const mp3Path = resolve(dir, `${suffix}.mp3`);
    const wavPath = resolve(dir, `${suffix}.wav`);
    try {
      await writeFile(mp3Path, Buffer.from(await response.arrayBuffer()));
      const convertedDurationSec = await this.convertAudio(mp3Path, wavPath);
      const file = await stat(wavPath);
      const durationSec = Number.isFinite(convertedDurationSec) ? convertedDurationSec : 0;
      const rel = relative(resolve(outputRoot), wavPath).replace(/\\/g, "/");
      const result: SpeechGenerationResult = {
        uri: `asset:///${rel}`,
        bytes: file.size,
        format: "wav",
        durationSec: durationSec > 0 ? durationSec : request.targetDurationSec ?? 1,
        timing: { durationSec: durationSec > 0 ? durationSec : request.targetDurationSec ?? 1, alignment: "none" },
        provider: "elevenlabs",
        model: this.model,
        voiceIdentity: request.voices.narrator.profile.canonicalId,
        configurationFingerprint: this.metadata.identity.configurationFingerprint,
        generationSource: "elevenlabs",
        generationModel: this.model,
        provenance: {
          capability: SPEECH_GENERATION_CAPABILITY,
          engineVoiceIdentity: request.voices.narrator.profile.canonicalId,
          providerVoiceId: voiceId,
          textSource: request.spokenScript ? "spokenScript" : "text",
        },
      };
      return result;
    } catch (cause) {
      throw new AudioProviderError("ElevenLabs audio could not be converted to the pipeline WAV format", "retryable_generation_failure", {
        provider: "elevenlabs",
        cause,
      });
    } finally {
      await unlink(mp3Path).catch(() => {});
    }
  }
}
