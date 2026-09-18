# Phase 13 — Character consistency layer (multi-episode real stills)

## What shipped

1. **Reference resolution** (`character-reference-resolve.ts`): reads each `Character.referenceAssetIds` (JSON array of asset UUIDs), loads matching `Asset` rows (`ownerType: character`, `assetType: character_portrait`, `status: ready`, `projectId` match).
2. **Cache / identity**: `characterReferenceFingerprint` is a stable hash of `{ characterId, assetId, version }` for all resolved portraits. It is part of `buildSceneCacheKey` for `media_generation` so stills invalidate when references change (`media-v5-phase13`).
3. **Prompts**: `buildVisualContinuityLockBlock` + expanded `buildCharacterLocationHints` (including `ageRange`) inject multi-episode continuity and portrait anchor lines. **DALL·E 3** is still **text-only** (Images Generations API); reference images are not uploaded to the API in this path—they anchor identity via language.
4. **Metadata on `scene_still`**: `characterReferenceFingerprint`, portrait/unresolved counts, `characterConsistencyStatus` (`ok` | `reference_gaps`).
5. **Modes** (`CHARACTER_CONSISTENCY_MODE`): `off` | `warn` | `strict` (see `.env.example`).
6. **Validation**: OpenAI stills must carry `characterReferenceFingerprint`. With `CHARACTER_CONSISTENCY_ENFORCE_COVERAGE=true`, raster validation fails if `characterConsistencyStatus === reference_gaps`.
7. **Scene validation**: check `scene_still_character_reference_coverage` (fails when enforce is on and gaps persisted). **Repair** / **reroute** map that check to `media_generation`.

## Operator workflow

1. Create `character_portrait` assets (owner `character`, correct `projectId`) via your ingestion path.
2. Set `Character.referenceAssetIds` to a JSON array of those asset ids (e.g. via Prisma Studio or a future PATCH API).
3. Run media generation; prompts will emphasize continuity; strict mode blocks until all listed ids resolve.

## Phase 13.1 — image-conditioned path (implemented)

When `SCENE_IMAGE_PROVIDER=openai` and `SCENE_IMAGE_REFERENCE_MODE` is `conditioned` or `auto` (with resolved portraits), the backend calls **`POST /v1/images/edits`** with reference PNGs (`image[]` multipart) and **`OPENAI_IMAGE_CONDITIONED_MODEL`** (default `gpt-image-1`). Text-only **`/v1/images/generations`** with **`OPENAI_IMAGE_MODEL`** (default `dall-e-3`) is used for `text` mode or when `auto` has no portraits.

- **Strict honesty**: `conditioned` with zero resolved portraits fails at config time with `provider_configuration_failure`. If the edits route is selected but files are missing on disk under `ASSET_ROOT`, generation fails the same way (no silent downgrade to text-only).
- **Cache**: `buildSceneCacheKey` includes `sceneImageReferenceMode`, `openAiImageRoute` (`generations` | `edits`), and the effective model string so policy and API path changes invalidate stills.
- **Metadata** on `scene_still`: `sceneImageReferenceMode`, `openAiImageRoute`, `referenceImageCountForApi`, `imageApiRoute`.

## Future work

- Per-episode “approved look” selection and UI for reference management.
- Optional Path B: heuristic drift validation (faces / wardrobe) before assembly.
