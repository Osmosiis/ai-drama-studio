export type AmbientCue = {
  id: string;
  label: string;
  environment: string;
};

const AMBIENTS: AmbientCue[] = [
  { id: "amb_room", label: "Quiet room tone", environment: "room" },
  { id: "amb_street", label: "Distant street", environment: "street" },
  { id: "amb_rain", label: "Rain window", environment: "rain" },
  { id: "amb_phone_static", label: "Phone static", environment: "phone_static" },
  { id: "amb_night", label: "Night crickets", environment: "night_tension" },
  { id: "amb_crowd", label: "Crowd murmur", environment: "crowd" },
  { id: "amb_silence", label: "Silence pressure", environment: "silence_pressure" },
];

export function selectAmbientCue(input: {
  locationHint?: string;
  beatType?: string | null;
}): AmbientCue {
  const loc = (input.locationHint ?? "").toLowerCase();
  const beat = (input.beatType ?? "").toLowerCase();
  if (/street|city|alley/.test(loc)) {
    return AMBIENTS.find((a) => a.id === "amb_street") ?? AMBIENTS[0]!;
  }
  if (/rain|storm|wet/.test(loc)) {
    return AMBIENTS.find((a) => a.id === "amb_rain") ?? AMBIENTS[0]!;
  }
  if (/phone|call|text|message/.test(loc + beat)) {
    return AMBIENTS.find((a) => a.id === "amb_phone_static") ?? AMBIENTS[0]!;
  }
  if (/crowd|party|court/.test(loc)) {
    return AMBIENTS.find((a) => a.id === "amb_crowd") ?? AMBIENTS[0]!;
  }
  if (/reveal|confront|hook/.test(beat)) {
    return AMBIENTS.find((a) => a.id === "amb_silence") ?? AMBIENTS[0]!;
  }
  if (/night|dark|alone/.test(loc + beat)) {
    return AMBIENTS.find((a) => a.id === "amb_night") ?? AMBIENTS[0]!;
  }
  return AMBIENTS.find((a) => a.id === "amb_room") ?? AMBIENTS[0]!;
}
