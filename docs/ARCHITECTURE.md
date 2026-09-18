# AI Drama Studio — System Architecture

This document maps the [build plan](./AI_DRAMA_STUDIO_BUILD_PLAN.md) to a concrete repository layout, runtime boundaries, and data flow. It is the single source of truth for how modules connect; implementation details live next to code.

## Design goals

1. **Orchestration first** — The API owns project lifecycle and stage transitions; workers execute idempotent jobs with persisted inputs/outputs.
2. **Contracts everywhere** — `@ai-drama/contracts` (Zod) is the boundary between HTTP, DB projections, and workers. No ad-hoc JSON in the UI.
3. **Resumability** — `PipelineRun` records current stage, checkpoint JSON, and per-scene status so a crash resumes from the last completed unit of work.
4. **Selective repair** — Scenes and assets version independently; repair touches only failing `owner_id` rows.

## High-level diagram

```mermaid
flowchart TB
  subgraph ui [frontend Internal dashboard]
    CP[Project CRUD]
    MON[Run / stage / scene status]
    DL[Exports]
  end

  subgraph api [backend]
    PM[Project Manager]
    ORCH[Orchestrator]
    EV[Event log]
  end

  subgraph data [Persistence]
    DB[(PostgreSQL / Neon via Prisma)]
    FS[Blob storage path for assets]
  end

  subgraph workers [Future workers queue]
    W1[Planning]
    W2[Continuity]
    W3[Script]
    W4[Media / TTS / Subs]
    W5[Assemble / Validate / Repair]
  end

  CP --> PM
  MON --> ORCH
  DL --> PM
  PM --> DB
  ORCH --> DB
  ORCH --> EV
  workers --> DB
  workers --> FS
```

## Pipeline stages (canonical)

Aligned with the build plan; encoded as `PipelineStage` in `@ai-drama/pipeline`.

| Order | Stage | Responsibility |
|------:|--------|------------------|
| 1 | `intake` | Persist project + validate config |
| 2 | `planning` | Story blueprint, beats, episode split |
| 3 | `continuity_setup` | Character bible, world bible, series state seed |
| 4 | `script_generation` | Narration/dialogue, localized + subtitle scripts |
| 5 | `media_generation` | Reference + scene visuals |
| 6 | `audio_generation` | Voice map, TTS, timing metadata |
| 7 | `subtitle_generation` | Segments, burn-in plan |
| 8 | `assembly` | Sequence, motion, mux |
| 9 | `validation` | Rules, scores, pass/fail |
| 10 | `repair` | Selective rerender + reassemble |
| 11 | `export` | Final MP4 + metadata + READY |

Stages advance only when the previous stage’s gate passes (or is skipped by policy). `repair` loops back to failed substeps without resetting successful scenes.

## Repository layout

```
content/
├── docs/
│   ├── AI_DRAMA_STUDIO_BUILD_PLAN.md
│   └── ARCHITECTURE.md
├── packages/
│   ├── contracts/       # Zod schemas + JSON types (API/worker boundary)
│   └── pipeline/        # Stage enum, scene lifecycle, retry policy types
├── prisma/
│   └── schema.prisma    # Canonical persistence (mirrors contracts)
├── prompts/             # Config-driven templates (paths referenced by code, not inline blobs)
├── config/
│   └── default.json     # Defaults; env overrides for secrets/paths
├── backend/             # Fastify: REST + orchestration hooks (Phase 1+)
└── frontend/            # Internal dashboard (Phase 1)
```

## Package responsibilities

| Package | Role |
|---------|------|
| `@ai-drama/contracts` | Serializable shapes for Project, Episode, Scene, Asset, ValidationResult, pipeline DTOs. Used for request/response validation and worker payloads. |
| `@ai-drama/pipeline` | `PipelineStage`, `SceneStatus`, `ProjectStatus`, retry limits, transition helpers (pure functions, no I/O). |

## Worker contract (future)

Workers consume messages containing: `projectId`, `runId`, `stage`, `targetRef` (scene id or episode id), `inputSnapshotVersion`, `idempotencyKey`. They write outputs only through the API or a shared library that updates DB + blob paths in one transaction.

## Validation and repair flow

```mermaid
stateDiagram-v2
  [*] --> pending
  pending --> running : start job
  running --> completed : success
  running --> failed : error
  failed --> running : retry (policy)
  failed --> repair_queued : validation fail
  repair_queued --> running : selective rerender
  completed --> [*]
```

Scene-level status drives repair: only `failed` or below-threshold `quality_score` scenes re-enter the media/audio/assembly path.

## Configuration

- **Non-secret**: `config/default.json` — retry caps, stage timeouts, feature flags.
- **Secret / paths**: `.env` — `DATABASE_URL` (Neon `postgresql://…?sslmode=require`), `ASSET_ROOT`, API keys for providers (added when media/TTS are wired).

### Scene stills (media_generation) — strict default

- **`SCENE_IMAGE_MODE`** defaults to **`strict`**: the pipeline does **not** silently fall back to SVG prompt cards when a real image provider (e.g. OpenAI Images) is selected or implied. Missing keys, provider HTTP/API errors, and failed validation on returned PNGs fail the stage with structured failure classes; pipeline events and diagnostics record counts by `mediaFailureCode`.
- **`SCENE_IMAGE_MODE=fallback`** allows heuristic SVG only in **non-production** (`NODE_ENV !== production`) for local development. Production ignores fallback for provider outcomes — failures stay loud.
- **`SCENE_IMAGE_PROVIDER=heuristic`** explicitly requests SVG placeholders (no OpenAI key). **`SCENE_IMAGE_PROVIDER=openai`** requires **`OPENAI_API_KEY`** or configuration errors fail immediately. **`auto`** uses OpenAI when a key is present; without a key, **strict** (or any production run) fails until you set a key or switch to **`heuristic`**.

## Deployment (Vercel + DO + Neon)

- **Frontend (`frontend/`)**: Deploy on **Vercel** — set project **Root Directory** to `frontend`, install/build commands are in `frontend/vercel.json`. Set **`VITE_API_URL`** to your public API origin (e.g. `https://api.yourdomain.com`, no trailing slash).
- **Backend (`backend/`)**: Run on **DigitalOcean** (Droplet, App Platform with Docker, etc.) using the repo **`Dockerfile`**: `docker build -t ai-drama-api .` from the repo root, then run with **`DATABASE_URL`** (Neon) and **`API_PORT`** / **`API_HOST`** env vars.
- **Database**: **Neon** Postgres — paste the connection string into `.env` / DO secrets. Prefer creating a migration locally (`pnpm db:migrate`) once the schema is stable, then rely on `prisma migrate deploy` in Docker (the `docker-entrypoint.sh` uses **`migrate deploy`** when `migration.sql` files exist, otherwise **`db push`** for first-time bootstrap).

## Technology choices (Phase 0–1)

| Layer | Choice | Rationale |
|-------|--------|-----------|
| Runtime | Node 22 + TypeScript | Shared types, Zod, Fastify ecosystem |
| Monorepo | pnpm workspaces | Lightweight, strict deps |
| API | Fastify | Low overhead, schema-friendly |
| DB | PostgreSQL (Neon) + Prisma | Hosted DB for deploy; same schema for local dev with Neon URL in `.env` |
| UI (Phase 1) | Vite + React | Fast internal dashboard |

Redis/BullMQ can slot in later without changing domain models: `PipelineRun` already separates logical stage from execution queue.

## Phase 0 (foundation) — complete in repo

- **Packages**: `@ai-drama/pipeline` (stages, scene/project/episode/run/asset statuses, scene transition map, retry policy), `@ai-drama/contracts` (Zod DTOs for all domain entities, checkpoint + worker/validation interfaces, prompt registry schema).
- **Persistence**: `prisma/schema.prisma` aligned with data model; `PipelineRun.checkpoint` uses structured `PipelineCheckpointSchema` (validated at API boundary where applicable).
- **Config**: `config/default.json`, `config/prompt-registry.json` + `prompts/stages/*.md` placeholders.
- **API**: Fastify health, validated prompt registry endpoint, project CRUD + stub pipeline with checkpoint merge helpers.

## Phase 1 (control panel) — in repo

- **`frontend/`**: Vite + React internal UI — project list, create project, project detail with **settings (PATCH)**, **pipeline** (start / advance / cancel stub), **runs** table, **episodes & scenes** (from DB; empty until later phases), **event log** (polls while a run is `running`).
- **API**: `@fastify/cors`, `PATCH /projects/:id`, `GET /projects/:id/episodes`, `GET /projects/:id/pipeline/events`, `POST /projects/:id/pipeline/cancel`.

Run locally: from the repo root run **`pnpm install`** whenever `package.json` changes (or you see `vite: not found` / missing packages), then terminal A `pnpm dev:api`, terminal B `pnpm dev:web`. Optional `frontend/.env` with `VITE_API_URL=http://localhost:3003`; the web app defaults to that if unset.

## Production & future mobile / subscriptions

- **API**: Validated env (`backend/src/config/env.ts`), `@fastify/helmet` (security headers), global `@fastify/rate-limit`, strict **CORS** in production via **`CORS_ORIGIN`** (comma-separated origins for web + hybrid shells), optional **`TRUST_PROXY`** behind a reverse proxy, **`GET /ready`** for DB readiness (orchestrators), graceful **SIGTERM/SIGINT** shutdown with Prisma disconnect.
- **Deploy**: Same **`Dockerfile`** at repo root; run migrations with **`prisma migrate deploy`** (see `docker-entrypoint.sh`). CI builds packages + API + web in **`.github/workflows/ci.yml`**.
- **Billing (stub)**: Prisma models **`Account`**, **`Subscription`**, and optional **`Project.accountId`** are ready for sign-in + Stripe (or App Store / Play Billing for a native shell). No payment or auth flows are wired yet; add JWT/session, webhooks, and entitlements when you open subscriptions.

## Current phase status

- **Phase 10 complete**: resume, cache/reuse, retry intelligence, diagnostics, and budget controls are wired with operator visibility.
- **Phase 11 complete (core)**: FFmpeg-based scene segments + concat + render validation, with checkpoint/budget/repair preserved.
- **Phase 12 in progress**: TikTok-native hook engine, 30/45/60s pacing templates, speech markup + voice profiles, soundtrack/ambient layer planning, extended validation/repair/diagnostics — all extending existing stages without redesigning orchestration.
