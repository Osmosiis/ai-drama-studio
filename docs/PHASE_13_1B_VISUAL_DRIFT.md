# Phase 13.1b — Visual drift detection (heuristic)

## What it does

During **`runValidationForProject`**, for each scene with a ready **PNG/WebP** `scene_still`, the backend runs **ffmpeg**-based **8×8 grayscale average hashes** (no extra npm image libs):

1. **`visual_drift_reference_similarity`** — center-crop hash of the still vs each resolved **character_portrait** (same order as Phase 13 reference resolution). **Hamming distance** over 64 bits vs `VISUAL_DRIFT_REF_MAX_HAMMING` (default **22**). Per-character drift hints are listed in **`visual_drift_character_level_flags`** when over threshold.
2. **`visual_drift_episode_chain`** — full-frame hash of this still vs the **previous scene’s** active still in the same episode vs `VISUAL_DRIFT_CHAIN_MAX_HAMMING` (default **32**). Scene 1 skips chain (no prior).
3. **`visual_drift_prompt_cast_mentions`** — text-only: character names appearing in the prompt (always `pass`, diagnostic detail).
4. **`visual_drift_location_context_hint`** — placeholder context (always `pass`); no pixel-level location classifier in 13.1b.

## Modes (`VISUAL_DRIFT_MODE`)

| Mode | Behavior |
|------|-----------|
| `off` | No drift checks (default). |
| `report` | Computes metrics; **checks always pass** — use for telemetry / tuning thresholds. |
| `enforce` | Failed reference or chain checks **fail scene validation** → repair can route to **`media_generation`**. |

## Persistence & UI

- Results are stored in **`ValidationResult.checks`** (same as other scene checks).
- **Diagnostics** API exposes `visualDriftDiagnostics: { failedChecks, checksObserved }`.
- **Repair**: `visual_drift_reference_similarity` and `visual_drift_episode_chain` failures map through **`routeRepairStage`** / **`inferUpstreamReroute`** to **`media_generation`**.

## Limitations

- Heuristic only — not face recognition; center-crop vs portrait can misfire on composition.
- Requires **ffmpeg** on the server path (same as assembly).
- Wardrobe / semantic “wrong outfit” is **not** detected without a vision model (future Phase 13.2+).
