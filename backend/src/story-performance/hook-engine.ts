/**
 * TikTok hook engine: first 1–3 seconds must earn attention.
 */

export type HookGenre =
  | "betrayal"
  | "fear"
  | "suspense"
  | "forbidden_secret"
  | "revenge"
  | "family_conflict"
  | "general";

const BANNED_OPENERS = [
  /^this is a story/i,
  /^once upon a time/i,
  /^let me tell you/i,
  /^in this video/i,
  /^today we/i,
  /^hello/i,
];

export function classifyHookGenre(storyExcerpt: string): HookGenre {
  const t = storyExcerpt.toLowerCase();
  if (/betray|cheat|lie|backstab/.test(t)) return "betrayal";
  if (/afraid|fear|terror|nightmare/.test(t)) return "fear";
  if (/secret|hidden|forbidden|no one knows/.test(t)) return "forbidden_secret";
  if (/revenge|payback|even/.test(t)) return "revenge";
  if (/mother|father|family|inherit/.test(t)) return "family_conflict";
  if (/wait|door|message|phone|watching/.test(t)) return "suspense";
  return "general";
}

const HOOK_TEMPLATES: Record<HookGenre, string[]> = {
  betrayal: [
    "He trusted the wrong person.",
    "She smiled while she ruined him.",
    "The truth was worse than the lie.",
  ],
  fear: [
    "Something followed her home.",
    "The lights died before he could scream.",
    "She was never alone in that house.",
  ],
  suspense: [
    "The message came from a dead number.",
    "The door opened on its own.",
    "Three seconds. That was all she had.",
  ],
  forbidden_secret: [
    "Nobody was supposed to read that file.",
    "The will named a stranger.",
    "They buried the evidence — not the body.",
  ],
  revenge: [
    "He came back for what they owed.",
    "She remembered every name.",
    "The debt was finally due.",
  ],
  family_conflict: [
    "Blood did not mean loyalty.",
    "The inheritance came with a knife.",
    "Her mother chose silence over her.",
  ],
  general: [
    "Nothing about that night was accidental.",
    "She should have walked away.",
    "The cost arrived before the warning.",
  ],
};

export function pickHookLine(genre: HookGenre, seed: string): string {
  const list = HOOK_TEMPLATES[genre] ?? HOOK_TEMPLATES.general;
  let h = 0;
  for (let i = 0; i < seed.length; i++) h = (h + seed.charCodeAt(i) * (i + 1)) % 1_000_000;
  return list[h % list.length]!;
}

/**
 * Ensures opening narration is a punchy hook line (≤ ~90 chars, no banned openers).
 */
export function composeOpeningHookLine(input: {
  episodeHook: string | null;
  storySeed: string;
  title: string;
}): { hookLine: string; hookType: HookGenre; hookScore: number } {
  const genre = classifyHookGenre(input.storySeed);
  const candidate =
    input.episodeHook && input.episodeHook.trim().length > 0
      ? input.episodeHook.trim()
      : pickHookLine(genre, input.storySeed + input.title);

  const cleaned = candidate.replace(/\s+/g, " ").trim();
  const short =
    cleaned.length > 100 ? `${cleaned.slice(0, 97).trim()}…` : cleaned;

  let line = short;
  for (const re of BANNED_OPENERS) {
    if (re.test(line)) {
      line = pickHookLine(genre, input.storySeed);
      break;
    }
  }

  const hookScore = scoreHookLine(line);
  return { hookLine: line, hookType: genre, hookScore: hookScore.score };
}

export function scoreHookLine(line: string): { score: number; reasons: string[] } {
  const reasons: string[] = [];
  let score = 0.5;
  const t = line.trim();
  if (t.length <= 80) {
    score += 0.15;
    reasons.push("concise");
  } else {
    reasons.push("long_line");
  }
  if (t.length >= 12) {
    score += 0.1;
    reasons.push("substantive");
  }
  if (!BANNED_OPENERS.some((re) => re.test(t))) {
    score += 0.15;
    reasons.push("not_meta_opener");
  }
  if (/[.!?]$/.test(t)) {
    score += 0.05;
    reasons.push("punctuated");
  }
  if (/^(he|she|they|the|it)\b/i.test(t)) {
    score += 0.05;
    reasons.push("in_medias_res");
  }
  return { score: Math.min(1, score), reasons };
}
