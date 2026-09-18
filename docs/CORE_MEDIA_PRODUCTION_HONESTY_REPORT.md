# Core media production honesty (audit report)

This document summarizes **silent degradation risks** addressed in code, **structured failure codes** (`coreFailureCode` / `CoreMediaFailureCode`), and **intentional dev-only** behavior that remains.

## Policy knob

- **`CORE_MEDIA_MODE`** (`strict` | `fallback`): optional; defaults to **`SCENE_IMAGE_MODE`** when unset so one env knob can align scene images with audio/subtitle/assembly honesty.
- **Production** (`NODE_ENV=production`): cue substitution and synthetic subtitle fillers follow the same rule as scene images — **no non-strict substitutions**, regardless of `CORE_MEDIA_MODE`.

## Changes made (no orchestration redesign)

| Area | Change |
|------|--------|
| **Soundtrack / ambient resolvers** | Unknown cue IDs no longer map to `fallback_default` in strict mode (or in production). Throws `CoreMediaError` with `configuration_failure`. |
| **Subtitle generation** | Empty subtitle plan no longer silently mints stage-direction cues in strict / production; scene fails with `configuration_failure` and an error-level pipeline event. |
| **Audio / subtitle runs** | Validation and provider failures emit **`error`** pipeline events with `coreFailureCode`; failed assets include `coreFailureCode` metadata. Heuristic ffmpeg failures wrap `CoreMediaError` (`provider_request_failure`). |
| **Segment render** | Mix / ffmpeg failures throw `CoreMediaError` (`mix_failure` / `render_failure`). Assembly logs **`error`** events with `coreFailureCode`; failed `scene_video` / `final_mp4` rows include `coreFailureCode` where applicable. |
| **Diagnostics / UI** | `/projects/:id/diagnostics` exposes **`coreMediaFailureCountsByCode`**; Project detail shows “core media failures (by code)”. |

## Repair compatibility

- Assembly failure **reason strings** keep the existing `typedFailure` prefixes (`segment_render_failure:…`, `concat_graph_failure:…`, etc.) so targeted repair routing stays valid.
- Optional field **`coreFailureCode`** on assembly result failures is additive only.

## Intentional degraded / dev-only paths (unchanged by design)

1. **Heuristic scene audio** (`generateHeuristicAudioPlan`): still produces a sine wave as the only implemented “voice” until a real TTS provider is wired. Metadata remains explicit (`generationSource: heuristic`). Failures are now surfaced with structured codes when ffmpeg or validation fails.
2. **Heuristic subtitles** (`generateHeuristicSubtitleTrack`): still writes VTT from plan lines; when **`CORE_MEDIA_MODE=fallback`** and **not production**, empty plans may still use built-in placeholder cue lines (dev ergonomics).
3. **Soundtrack / ambient library generation**: when a **known** cue has no cached WAV yet, ffmpeg still **synthesizes** sine/noise beds. This is documented library behavior, not an unknown-cue substitution.
4. **`SCENE_IMAGE_PROVIDER=auto`**: unchanged; remains a separate concern from `CORE_MEDIA_MODE` (see `.env.example` and `env.ts`).

## Failure code reference

`CoreMediaFailureCode`: `configuration_failure`, `provider_request_failure`, `output_validation_failure`, `render_failure`, `mix_failure`, `concat_final_output_failure`.

Scene **still** images continue to use `MediaFailureCode` / `mediaFailureCode` on `media_generation` events.
