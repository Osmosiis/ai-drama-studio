import type { Episode, Scene } from "@prisma/client";
import type { ScenePlanningPatch } from "./heuristic-scene-planning.js";

const VALID_TRANSITIONS = new Set(["cold_open", "cut", "crossfade", "match_cut"]);

function asObj(v: unknown): Record<string, unknown> | null {
  return v && typeof v === "object" && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : null;
}

export function validateScenePlanningOrThrow(
  episodes: (Episode & { scenes: Scene[] })[],
  patches: ScenePlanningPatch[],
) {
  const byScene = new Map(patches.map((p) => [p.sceneId, p]));
  for (const ep of episodes) {
    const nScenes = Math.max(ep.scenes.length, 1);
    const perSceneBudget =
      (ep.durationTargetSec && ep.durationTargetSec > 0
        ? ep.durationTargetSec
        : 60) / nScenes;

    for (const sc of ep.scenes) {
      const patch = byScene.get(sc.id);
      if (!patch) throw new Error(`Missing planning patch for scene ${sc.id}`);
      if (!patch.prompt.trim()) throw new Error(`Empty prompt for scene ${sc.id}`);
      if (!patch.fallbackPrompt.trim()) {
        throw new Error(`Empty fallback prompt for scene ${sc.id}`);
      }

      const mp = asObj(patch.motionPlan);
      if (!mp) throw new Error(`Missing motion plan object for scene ${sc.id}`);

      const shotType = mp.shotType;
      const cameraMove = mp.cameraMove;
      const transitionHint = mp.transitionHint;
      const continuityInjected = mp.continuityInjected;
      if (typeof shotType !== "string" || !shotType) {
        throw new Error(`shotType missing for scene ${sc.id}`);
      }
      if (typeof cameraMove !== "string" || !cameraMove) {
        throw new Error(`cameraMove missing for scene ${sc.id}`);
      }
      if (typeof transitionHint !== "string" || !VALID_TRANSITIONS.has(transitionHint)) {
        throw new Error(`transitionHint invalid for scene ${sc.id}`);
      }
      if (typeof continuityInjected !== "boolean") {
        throw new Error(`continuityInjected missing for scene ${sc.id}`);
      }

      // First scene should be cold_open or cut; later scenes should not be cold_open.
      if (sc.sceneNumber === 1 && !["cold_open", "cut"].includes(transitionHint)) {
        throw new Error(`transitionHint invalid for first scene ${sc.id}`);
      }
      if (sc.sceneNumber > 1 && transitionHint === "cold_open") {
        throw new Error(`cold_open only valid for first scene ${sc.id}`);
      }

      const audio = asObj(sc.audioPlan);
      if (!audio) throw new Error(`Phase 4 audioPlan missing for scene ${sc.id}`);
      const est = audio.estimatedDurationSec;
      if (typeof est === "number" && est > perSceneBudget * 1.8) {
        throw new Error(
          `Estimated duration too high for scene ${sc.id} (${est}s > budget ~${perSceneBudget.toFixed(1)}s)`,
        );
      }
    }
  }
}
