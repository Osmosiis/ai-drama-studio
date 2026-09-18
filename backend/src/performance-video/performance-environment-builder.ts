import { stableHash } from "../lib/cache-key.js";
import type { Character, Location } from "@prisma/client";
import type { InferredEnvironment } from "./performance-shot-spec.js";

function textBlob(parts: string[]): string {
  return parts.join(" ").toLowerCase();
}

/**
 * Prefer explicit Location rows; otherwise infer from story + scene text.
 */
export function buildPerformanceEnvironment(input: {
  sourceStory: string;
  sceneSummary: string;
  scenePrompt: string;
  locations: Location[];
  characters: Character[];
}): InferredEnvironment {
  const story = textBlob([input.sourceStory, input.sceneSummary, input.scenePrompt]);

  if (input.locations.length > 0) {
    const L = input.locations[0]!;
    const desc = L.description?.trim() ?? "";
    return {
      label: L.name,
      setting: story.includes("inside") || story.includes("room") ? "indoor" : "mixed",
      density: story.includes("traffic") || story.includes("city") ? "urban" : "mixed",
      timeOfDay: "story_default",
      mood: "from_location",
      visualAnchors: [L.name, desc.slice(0, 200)],
    };
  }

  let setting: InferredEnvironment["setting"] = "mixed";
  if (story.includes("jungle") || story.includes("bush") || story.includes("savanna") || story.includes("lion")) {
    setting = "outdoor";
  } else if (story.includes("office") || story.includes("room") || story.includes("house")) {
    setting = "indoor";
  }

  let density: InferredEnvironment["density"] = "mixed";
  if (story.includes("lagos") || story.includes("traffic") || story.includes("street")) density = "urban";
  if (story.includes("lion") || story.includes("wild")) density = "wilderness";

  const timeOfDay =
    story.includes("night") || story.includes("evening")
      ? "night"
      : story.includes("dawn") || story.includes("morning")
        ? "morning"
        : "day";

  const mood =
    story.includes("attack") || story.includes("danger")
      ? "high_stakes"
      : story.includes("family") || story.includes("love")
        ? "intimate"
        : "dramatic";

  const label =
    story.includes("lion") && story.includes("attack")
      ? "open terrain near wild edge"
      : story.includes("lagos")
        ? "dense urban road"
        : "inferred_story_location";

  return {
    label,
    setting,
    density,
    timeOfDay,
    mood,
    visualAnchors: [label, `mood:${mood}`, `time:${timeOfDay}`],
  };
}

export function environmentFingerprint(env: InferredEnvironment): string {
  return stableHash(env);
}
