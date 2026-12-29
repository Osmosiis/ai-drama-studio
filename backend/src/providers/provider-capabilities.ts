import { serverEnv } from "../config/env.js";

export type ProviderCapabilityId = "planning" | "scenePlanning" | "image" | "video" | "narration";

export type ProviderCapabilityStatus = {
  id: string;
  label: string;
  configured: boolean;
  capabilities: ProviderCapabilityId[];
  missingSecrets: string[];
  note?: string;
};

export function getProviderCapabilities(): ProviderCapabilityStatus[] {
  const paidCallsEnabled = serverEnv.PAID_PROVIDER_GENERATION_ENABLED;
  const requirePaidAuthorization = paidCallsEnabled ? [] : ["PAID_PROVIDER_GENERATION_ENABLED"];
  const paidNote = paidCallsEnabled
    ? "Paid provider calls are enabled for this environment."
    : "Paid calls are blocked until a concrete test and spend limit are authorized.";
  return [
    {
      id: "openai",
      label: "OpenAI",
      configured: Boolean(paidCallsEnabled && serverEnv.OPENAI_API_KEY?.trim()),
      capabilities: ["planning", "scenePlanning", "image", "video"],
      missingSecrets: [
        ...(!serverEnv.OPENAI_API_KEY?.trim() ? ["OPENAI_API_KEY"] : []),
        ...requirePaidAuthorization,
      ],
      note: paidNote,
    },
    {
      id: "anthropic",
      label: "Claude",
      configured: Boolean(paidCallsEnabled && serverEnv.ANTHROPIC_API_KEY?.trim()),
      capabilities: ["planning", "scenePlanning"],
      missingSecrets: [
        ...(!serverEnv.ANTHROPIC_API_KEY?.trim() ? ["ANTHROPIC_API_KEY"] : []),
        ...requirePaidAuthorization,
      ],
      note: paidNote,
    },
    {
      id: "runway",
      label: "Runway",
      configured: Boolean(paidCallsEnabled && serverEnv.RUNWAY_API_KEY?.trim()),
      capabilities: ["video"],
      missingSecrets: [
        ...(!serverEnv.RUNWAY_API_KEY?.trim() ? ["RUNWAY_API_KEY"] : []),
        ...requirePaidAuthorization,
      ],
      note: paidNote,
    },
    {
      id: "elevenlabs",
      label: "ElevenLabs",
      configured: Boolean(
        paidCallsEnabled && serverEnv.ELEVENLABS_API_KEY?.trim() && serverEnv.ELEVENLABS_VOICE_ID?.trim(),
      ),
      capabilities: ["narration"],
      missingSecrets: [
        ...(!serverEnv.ELEVENLABS_API_KEY?.trim() ? ["ELEVENLABS_API_KEY"] : []),
        ...(!serverEnv.ELEVENLABS_VOICE_ID?.trim() ? ["ELEVENLABS_VOICE_ID"] : []),
        ...requirePaidAuthorization,
      ],
      note: paidNote,
    },
    {
      id: "heuristic",
      label: "Heuristic",
      configured: true,
      capabilities: ["planning", "scenePlanning", "image"],
      missingSecrets: [],
      note: "Local heuristic output; not a substitute for generated speech or moving video.",
    },
    {
      id: "off",
      label: "Disabled",
      configured: true,
      capabilities: ["video", "narration"],
      missingSecrets: [],
    },
  ];
}
