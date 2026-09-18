export type SoundtrackCue = {
  id: string;
  label: string;
  mood: string;
  tension: number;
};

const CUES: SoundtrackCue[] = [
  { id: "bed_tension_low", label: "Low tension pulse", mood: "tension", tension: 0.35 },
  { id: "bed_tension_mid", label: "Mid tension pulse", mood: "tension", tension: 0.55 },
  { id: "bed_reveal_sting", label: "Reveal pad", mood: "reveal", tension: 0.75 },
  { id: "bed_sad_piano", label: "Sad piano bed", mood: "sadness", tension: 0.4 },
  { id: "bed_romantic_haze", label: "Soft romantic", mood: "romance", tension: 0.3 },
  { id: "bed_thriller_tick", label: "Thriller tick", mood: "suspense", tension: 0.65 },
];

export function selectSoundtrackCue(input: {
  beatType?: string | null;
  emotionTag?: string;
}): SoundtrackCue {
  const beat = (input.beatType ?? "").toLowerCase();
  const em = (input.emotionTag ?? "").toLowerCase();
  if (/hook|opening/.test(beat) || /suspense|secret/.test(em)) {
    return CUES.find((c) => c.id === "bed_thriller_tick") ?? CUES[0]!;
  }
  if (/payoff|reveal|twist/.test(beat) || /reveal|shock/.test(em)) {
    return CUES.find((c) => c.id === "bed_reveal_sting") ?? CUES[0]!;
  }
  if (/sad|grief|loss/.test(em)) {
    return CUES.find((c) => c.id === "bed_sad_piano") ?? CUES[0]!;
  }
  if (/romance|love/.test(em)) {
    return CUES.find((c) => c.id === "bed_romantic_haze") ?? CUES[0]!;
  }
  if (/escalat|crisis|conflict/.test(beat)) {
    return CUES.find((c) => c.id === "bed_tension_mid") ?? CUES[0]!;
  }
  return CUES.find((c) => c.id === "bed_tension_low") ?? CUES[0]!;
}
