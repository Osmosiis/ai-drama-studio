import type { Project, StoryBlueprint } from "@prisma/client";
import type { LanguageModelGenerationDescriptor } from "../providers/language-model.js";
import { normalizeStoryText } from "../planning/normalize-story.js";

export type CharacterSeed = {
  name: string;
  role: string;
  ageRange: string | null;
  appearanceTraits: Record<string, unknown>;
  wardrobeTraits: Record<string, unknown>;
  personalityTraits: Record<string, unknown>;
  emotionalProfile: Record<string, unknown> | null;
  voiceProfile: Record<string, unknown> | null;
};

export type LocationSeed = {
  name: string;
  description: string;
  visualTraits: Record<string, unknown>;
  timeOfDayDefaults: Record<string, unknown> | null;
  recurringUsage: Record<string, unknown> | null;
};

export type HeuristicContinuityResult = {
  characters: CharacterSeed[];
  locations: LocationSeed[];
  knownSecrets: unknown[];
  unresolvedConflicts: unknown[];
  relationshipStates: unknown[];
  emotionalStates: Record<string, unknown>;
  wardrobeStates: Record<string, unknown>;
  locationStates: Record<string, unknown>;
  snapshotPayload: Record<string, unknown>;
  generation?: LanguageModelGenerationDescriptor;
};

const STOP = new Set(
  [
    "The",
    "And",
    "But",
    "She",
    "Her",
    "His",
    "Him",
    "They",
    "Them",
    "Their",
    "There",
    "This",
    "That",
    "Then",
    "Than",
    "With",
    "From",
    "Into",
    "Over",
    "After",
    "Before",
    "When",
    "What",
    "Where",
    "While",
    "Your",
    "Our",
    "Its",
    "Not",
    "All",
    "One",
    "Two",
    "How",
    "Why",
    "Who",
    "Will",
    "Just",
    "Only",
    "Even",
    "Ever",
    "Every",
    "Some",
    "Such",
    "Very",
    "Still",
    "Also",
    "Back",
    "Well",
    "Now",
    "New",
    "Old",
    "Man",
    "Woman",
    "Boy",
    "Girl",
    "Mother",
    "Father",
    "Son",
    "Daughter",
    "Young",
    "Little",
    "Great",
    "Good",
    "Bad",
    "Big",
    "Small",
    "Long",
    "Last",
    "First",
    "Next",
    "Same",
    "Other",
    "Another",
    "Many",
    "Much",
    "More",
    "Most",
    "Both",
    "Each",
    "Few",
    "Several",
    "Someone",
    "Something",
    "Nothing",
    "Everyone",
    "Anyone",
    "Today",
    "Tomorrow",
    "Yesterday",
    "Once",
    "Again",
    "Here",
    "Away",
    "Down",
    "Out",
    "Off",
    "Too",
    "Yes",
    "No",
    "God",
    "Lord",
    "King",
    "Queen",
    "Mr",
    "Mrs",
    "Ms",
    "Dr",
  ].map((s) => s.toLowerCase()),
);

const SETTING_WORDS = [
  "village",
  "city",
  "town",
  "house",
  "palace",
  "school",
  "hospital",
  "bridge",
  "market",
  "street",
  "office",
  "church",
  "temple",
  "factory",
  "hotel",
  "mansion",
  "cottage",
  "square",
  "harbor",
  "forest",
  "desert",
  "mountain",
  "river",
  "kitchen",
  "bedroom",
  "garden",
  "courtyard",
];

function tokenizeNames(text: string): Map<string, number> {
  const counts = new Map<string, number>();
  const re = /\b([A-Z][a-z]+(?:\s+[A-Z][a-z]+)?)\b/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    const raw = m[1]!.trim();
    const key = raw.replace(/\s+/g, " ");
    const first = key.split(/\s+/)[0]!;
    if (STOP.has(first.toLowerCase())) continue;
    if (first.length < 2) continue;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}

function pickTopNames(counts: Map<string, number>, max: number): string[] {
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || b[0].length - a[0].length)
    .map(([name]) => name)
    .filter((n, i, arr) => arr.indexOf(n) === i)
    .slice(0, max);
}

function inferLocations(story: string, max: number): LocationSeed[] {
  const lower = story.toLowerCase();
  const found = new Set<string>();
  for (const w of SETTING_WORDS) {
    if (lower.includes(w)) {
      found.add(w.charAt(0).toUpperCase() + w.slice(1));
    }
  }
  const locRe =
    /(?:\b(?:at|in|near|from|inside|outside)\s+(?:the\s+)?)([a-z]{3,}(?:\s+[a-z]+)?)/gi;
  let m: RegExpExecArray | null;
  while ((m = locRe.exec(story)) !== null) {
    const phrase = m[1]!.trim();
    if (phrase.length < 3) continue;
    const cap = phrase.replace(/\b\w/g, (c) => c.toUpperCase());
    if (!STOP.has(cap.split(/\s+/)[0]!.toLowerCase())) found.add(cap);
  }
  const names = [...found].slice(0, max);
  return names.map((name) => ({
    name,
    description: `Recurring setting inferred from the story: ${name}. Anchor lighting and palette for vertical framing.`,
    visualTraits: {
      palette: ["warm practicals", "soft contrast"],
      architecture: "consistent with the drama's social class and era implied in the text",
      lighting: "high-key intimacy with selective shadows for tension",
      framing: "9:16 vertical; medium shots for dialogue beats",
    },
    timeOfDayDefaults: { preferred: "late afternoon", alternate: "night interior" },
    recurringUsage: { weight: "high", notes: "Reuse establishing beats to prevent environment drift." },
  }));
}

function roleForIndex(i: number, n: number): string {
  if (i === 0) return "protagonist";
  if (i === 1) return "deuteragonist";
  if (i === n - 1 && n > 2) return "antagonist_or_pressure";
  return "supporting";
}

function characterFromName(name: string, role: string, toneHint: string): CharacterSeed {
  return {
    name,
    role,
    ageRange: "adult",
    appearanceTraits: {
      build: "average",
      skinTone: "natural range — lock in casting reference",
      hair: "consistent cut and color across all scenes",
      distinguishingMarks: [],
      castingNotes: "Single locked portrait reference before scene generation.",
    },
    wardrobeTraits: {
      defaultOutfit: "era-appropriate signature look; minimal changes between parts unless plot-motivated",
      palette: ["2–3 locked colors"],
      continuityRule: "Same silhouette and accessories unless story explicitly changes status",
    },
    personalityTraits: {
      tags: ["driven", "emotionally exposed"],
      summary: `Core drive shaped by the premise; tone anchor: ${toneHint.slice(0, 120)}`,
    },
    emotionalProfile: {
      baselineStress: "elevated",
      arc: "pressure increases each beat until payoff",
    },
    voiceProfile: {
      register: "natural",
      pacing: "dialogue-forward for vertical retention",
      language: "match project target language for TTS",
    },
  };
}

export function buildHeuristicContinuity(
  project: Project,
  blueprint: StoryBlueprint,
): HeuristicContinuityResult {
  const story = normalizeStoryText(project.sourceStory);
  const extra = `${blueprint.summary} ${blueprint.premise} ${project.title}`;
  const counts = tokenizeNames(`${story}\n${extra}`);
  let names = pickTopNames(counts, 8);
  if (names.length === 0) {
    names = [project.title.trim().slice(0, 48) || "Lead"];
  }

  const characters = names.map((name, i) =>
    characterFromName(name, roleForIndex(i, names.length), blueprint.tone),
  );

  let locations = inferLocations(story, 5);
  if (locations.length === 0) {
    locations = [
      {
        name: "Primary setting",
        description:
          "Main recurring environment derived from the opening of the story — lock background motifs.",
        visualTraits: {
          palette: ["muted earth", "one accent"],
          setDressing: "repeat props for continuity",
          lighting: "consistent key direction",
        },
        timeOfDayDefaults: { preferred: "golden hour" },
        recurringUsage: { weight: "high", episodes: "all parts" },
      },
    ];
  }

  const knownSecrets = [
    {
      id: "secret_1",
      label: "A hidden motive or past event implied by the premise",
      revealedInPart: null as number | null,
    },
  ];

  const unresolvedConflicts = [
    {
      id: "conflict_1",
      summary: "Central opposition that should escalate each episode",
      parties: names.slice(0, 2),
    },
  ];

  const relationshipStates =
    names.length >= 2
      ? names.slice(0, Math.min(3, names.length - 1)).map((a, idx) => ({
          from: a,
          to: names[idx + 1]!,
          label: idx === 0 ? "bond / dependency" : "rivalry / mistrust",
        }))
      : [{ from: names[0]!, to: "world", label: "against circumstance" }];

  const emotionalStates: Record<string, unknown> = {};
  const wardrobeStates: Record<string, unknown> = {};
  for (const n of names) {
    emotionalStates[n] = { stress: 0.4, hope: 0.5, fear: 0.35 };
    wardrobeStates[n] = { outfitVersion: 1, notes: "baseline locked" };
  }

  const locationStates: Record<string, unknown> = {};
  for (const loc of locations) {
    locationStates[loc.name] = { familiarity: 1, lastSeenPart: 0 };
  }

  const snapshotPayload: Record<string, unknown> = {
    phase: "continuity_setup",
    source: "heuristic",
    blueprintId: blueprint.id,
    totalParts: blueprint.totalParts,
    characterNames: names,
    locationNames: locations.map((l) => l.name),
    createdReason: "Baseline bible + series memory seed after planning",
  };

  return {
    characters,
    locations,
    knownSecrets,
    unresolvedConflicts,
    relationshipStates,
    emotionalStates,
    wardrobeStates,
    locationStates,
    snapshotPayload,
  };
}
