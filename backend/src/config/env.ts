import { config } from "dotenv";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "../../..");

config({ path: join(repoRoot, ".env"), override: true });

function strip(v: string | undefined): string {
  const s = v?.trim() ?? "";
  if (
    (s.startsWith('"') && s.endsWith('"')) ||
    (s.startsWith("'") && s.endsWith("'"))
  ) {
    return s.slice(1, -1).trim();
  }
  return s;
}

const EnvSchema = z
  .object({
    NODE_ENV: z.enum(["development", "production", "test"]).default("development"),
    DATABASE_URL: z
      .preprocess((v) => {
        if (v === undefined || v === null || v === "") return undefined;
        const s = strip(String(v));
        return s === "" ? undefined : s;
      }, z.string().min(1).optional()),
    API_HOST: z.preprocess(
      (v) => (v === undefined || v === "" ? undefined : strip(String(v))),
      z.string().min(1).default("0.0.0.0"),
    ),
    API_PORT: z.preprocess(
      (v) => (v === undefined || v === "" ? undefined : v),
      z.coerce.number().int().min(1).max(65535).default(3003),
    ),
    CORS_ORIGIN: z.preprocess(
      (v) =>
        v === undefined || v === null || v === ""
          ? undefined
          : strip(String(v)),
      z.string().optional(),
    ),
    TRUST_PROXY: z.preprocess(
      (v) => v === true || v === "1" || v === "true",
      z.boolean().default(false),
    ),
    RATE_LIMIT_MAX: z.preprocess(
      (v) => (v === undefined || v === null || v === "" ? undefined : v),
      z.coerce.number().int().min(10).optional(),
    ),
    RATE_LIMIT_WINDOW_MS: z.preprocess(
      (v) => (v === undefined || v === null || v === "" ? undefined : v),
      z.coerce.number().int().min(1000).optional(),
    ),
    ASSET_ROOT: z.preprocess(
      (v) => (v === undefined || v === null || v === "" ? undefined : strip(String(v))),
      z.string().default("./data/assets"),
    ),
    BUDGET_MAX_ATTEMPTS_PER_RUN: z.coerce.number().int().positive().default(500),
    BUDGET_MAX_ATTEMPTS_PER_SCENE: z.coerce.number().int().positive().default(20),
    BUDGET_MAX_ATTEMPTS_PER_STAGE: z.coerce.number().int().positive().default(200),
    BUDGET_MAX_REPAIR_CYCLES: z.coerce.number().int().positive().default(10),
    BUDGET_MAX_REPEATED_FAILURE_PER_SCENE_CLASS: z.coerce.number().int().positive().default(3),
    BUDGET_SOFT_LIMIT_RATIO: z.coerce.number().min(0.1).max(0.99).default(0.8),
    BUDGET_COST_CEILING_USD: z.coerce.number().positive().default(25),
    BUDGET_POLICY_JSON: z.preprocess(
      (v) => (v === undefined || v === null || v === "" ? undefined : strip(String(v))),
      z.string().optional(),
    ),
    /** `heuristic` (SVG placeholder), `openai` (DALL·E / Images API), or `auto` (OpenAI when key set, else heuristic). */
    SCENE_IMAGE_PROVIDER: z.preprocess(
      (v) => (v === undefined || v === null || v === "" ? undefined : strip(String(v)).toLowerCase()),
      z.enum(["heuristic", "openai", "auto"]).default("auto"),
    ),
    OPENAI_API_KEY: z.preprocess(
      (v) => (v === undefined || v === null || v === "" ? undefined : strip(String(v))),
      z.string().min(1).optional(),
    ),
    ANTHROPIC_API_KEY: z.preprocess(
      (v) => (v === undefined || v === null || v === "" ? undefined : strip(String(v))),
      z.string().min(1).optional(),
    ),
    ANTHROPIC_MODEL: z.preprocess(
      (v) => (v === undefined || v === null || v === "" ? undefined : strip(String(v))),
      z.string().default("claude-sonnet-5-6"),
    ),
    RUNWAY_API_KEY: z.preprocess(
      (v) => (v === undefined || v === null || v === "" ? undefined : strip(String(v))),
      z.string().min(1).optional(),
    ),
    RUNWAY_MODEL: z.preprocess(
      (v) => (v === undefined || v === null || v === "" ? undefined : strip(String(v))),
      z.string().default("gen4.5"),
    ),
    ELEVENLABS_API_KEY: z.preprocess(
      (v) => (v === undefined || v === null || v === "" ? undefined : strip(String(v))),
      z.string().min(1).optional(),
    ),
    ELEVENLABS_VOICE_ID: z.preprocess(
      (v) => (v === undefined || v === null || v === "" ? undefined : strip(String(v))),
      z.string().optional(),
    ),
    ELEVENLABS_MODEL: z.preprocess(
      (v) => (v === undefined || v === null || v === "" ? undefined : strip(String(v))),
      z.string().default("eleven_multilingual_v2"),
    ),
    PIPELINE_MAX_SCENE_RETRIES: z.preprocess(
      (v) => (v === undefined || v === null || v === "" ? undefined : Number(v)),
      z.number().int().min(1).max(10).optional(),
    ),
    PAID_PROVIDER_GENERATION_ENABLED: z.preprocess(
      (v) => v === true || (typeof v === "string" && strip(v).toLowerCase() === "true"),
      z.boolean(),
    ).default(false),
    OPENAI_IMAGE_MODEL: z.preprocess(
      (v) => (v === undefined || v === null || v === "" ? undefined : strip(String(v))),
      z.string().optional(),
    ),
    /**
     * `strict` (default): no silent SVG fallback after a real provider is selected; missing key / API / raster validation = hard errors.
     * `fallback`: allows heuristic SVG only when `NODE_ENV !== "production"` (local engineering). Production always behaves as strict for provider outcomes.
     */
    SCENE_IMAGE_MODE: z.preprocess(
      (v) => (v === undefined || v === null || v === "" ? undefined : strip(String(v)).toLowerCase()),
      z.enum(["strict", "fallback"]).default("strict"),
    ),
    /**
     * Optional override for audio/subtitle/assembly honesty (cue substitution, synthetic subtitle fillers).
     * When unset, follows SCENE_IMAGE_MODE. Production never applies non-strict substitutions.
     */
    CORE_MEDIA_MODE: z.preprocess(
      (v) => (v === undefined || v === null || v === "" ? undefined : strip(String(v)).toLowerCase()),
      z.enum(["strict", "fallback"]).optional(),
    ),
    /**
     * Phase 13 — character portrait reference coverage for real stills.
     * `off`: prompt locks only; unresolved reference asset ids do not block generation.
     * `warn`: emit pipeline events when listed portrait ids are missing.
     * `strict`: fail media generation until every Character.referenceAssetId points to a ready character_portrait (or clear the bad ids).
     */
    CHARACTER_CONSISTENCY_MODE: z.preprocess(
      (v) => (v === undefined || v === null || v === "" ? undefined : strip(String(v)).toLowerCase()),
      z.enum(["off", "warn", "strict"]).default("off"),
    ),
    /**
     * When true, scene validation treats `reference_gaps` on an OpenAI still as a failing check (routes repair to media_generation).
     */
    CHARACTER_CONSISTENCY_ENFORCE_COVERAGE: z.preprocess(
      (v) => v === true || v === "1" || v === "true",
      z.boolean().default(false),
    ),
    /**
     * Phase 13.1 — OpenAI image path for scene stills when SCENE_IMAGE_PROVIDER=openai.
     * `text` — `/v1/images/generations` only (OPENAI_IMAGE_MODEL, default dall-e-3).
     * `conditioned` — `/v1/images/edits` with reference PNGs (OPENAI_IMAGE_CONDITIONED_MODEL, default gpt-image-2.6-sunburst); requires ≥1 resolved portrait.
     * `auto` — use edits when resolved portraits exist, else generations.
     */
    SCENE_IMAGE_REFERENCE_MODE: z.preprocess(
      (v) => (v === undefined || v === null || v === "" ? undefined : strip(String(v)).toLowerCase()),
      z.enum(["text", "conditioned", "auto"]).default("text"),
    ),
    /** Model for image-conditioned edits (GPT Image). Ignored when route is text-only generations. */
    OPENAI_IMAGE_CONDITIONED_MODEL: z.preprocess(
      (v) => (v === undefined || v === null || v === "" ? undefined : strip(String(v))),
      z.string().optional(),
    ),
    /** Portrait size for `/v1/images/edits` (GPT Image). */
    OPENAI_IMAGE_EDITS_SIZE: z.preprocess(
      (v) => (v === undefined || v === null || v === "" ? undefined : strip(String(v))),
      z.string().optional(),
    ),
    OPENAI_IMAGE_EDITS_QUALITY: z.preprocess(
      (v) => (v === undefined || v === null || v === "" ? undefined : strip(String(v)).toLowerCase()),
      z.enum(["low", "medium", "high", "auto"]).optional(),
    ),
    /**
     * Phase 13.1b — heuristic visual drift vs reference portraits + episode chain (ffmpeg 8×8 average hash).
     * `off` — skip. `report` — record metrics, checks always pass. `enforce` — failing checks fail validation (repair → media_generation).
     */
    VISUAL_DRIFT_MODE: z.preprocess(
      (v) => (v === undefined || v === null || v === "" ? undefined : strip(String(v)).toLowerCase()),
      z.enum(["off", "report", "enforce"]).default("off"),
    ),
    VISUAL_DRIFT_REF_MAX_HAMMING: z.coerce.number().int().min(0).max(64).default(22),
    VISUAL_DRIFT_CHAIN_MAX_HAMMING: z.coerce.number().int().min(0).max(64).default(32),
    /** Phase 14 — performance video: `off` | `stub` | `openai` */
    PERFORMANCE_VIDEO_PROVIDER: z.preprocess(
      (v) => (v === undefined || v === null || v === "" ? undefined : strip(String(v)).toLowerCase()),
      z.enum(["off", "stub", "openai", "runway"]).default("stub"),
    ),
    /** `strict` — fail pipeline when provider cannot produce video; `report` — log-only for diagnostics experiments */
    PERFORMANCE_VIDEO_MODE: z.preprocess(
      (v) => (v === undefined || v === null || v === "" ? undefined : strip(String(v)).toLowerCase()),
      z.enum(["strict", "report"]).default("strict"),
    ),
    OPENAI_VIDEO_MODEL: z.preprocess(
      (v) => (v === undefined || v === null || v === "" ? undefined : strip(String(v))),
      z.string().optional(),
    ),
    /** Optional override; default tries OpenAI-compatible video path when provider=openai */
    OPENAI_VIDEO_API_URL: z.preprocess(
      (v) => (v === undefined || v === null || v === "" ? undefined : strip(String(v))),
      z.string().optional(),
    ),
    /** Optional status endpoint root for async video jobs; defaults to OPENAI_VIDEO_API_URL without `/generations`. */
    OPENAI_VIDEO_STATUS_API_URL: z.preprocess(
      (v) => (v === undefined || v === null || v === "" ? undefined : strip(String(v))),
      z.string().optional(),
    ),
    OPENAI_VIDEO_TIMEOUT_MS: z.coerce.number().int().min(5000).max(600000).default(180000),
    OPENAI_VIDEO_POLL_INTERVAL_MS: z.coerce.number().int().min(500).max(30000).default(3000),
  })
  .superRefine((data, ctx) => {
    if (data.NODE_ENV === "production" && !data.DATABASE_URL) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "DATABASE_URL is required in production",
        path: ["DATABASE_URL"],
      });
    }
    const raw = data.DATABASE_URL;
    if (
      raw &&
      !raw.startsWith("postgresql://") &&
      !raw.startsWith("postgres://")
    ) {
      console.warn(
        "[env] DATABASE_URL should be a Postgres URL (e.g. postgresql://… from Neon).",
      );
    }
  });

function parseEnv() {
  return EnvSchema.parse({
    NODE_ENV: process.env.NODE_ENV,
    DATABASE_URL: process.env.DATABASE_URL,
    API_HOST: process.env.API_HOST,
    API_PORT: process.env.API_PORT,
    CORS_ORIGIN: process.env.CORS_ORIGIN,
    TRUST_PROXY: process.env.TRUST_PROXY,
    RATE_LIMIT_MAX: process.env.RATE_LIMIT_MAX,
    RATE_LIMIT_WINDOW_MS: process.env.RATE_LIMIT_WINDOW_MS,
    ASSET_ROOT: process.env.ASSET_ROOT,
    BUDGET_MAX_ATTEMPTS_PER_RUN: process.env.BUDGET_MAX_ATTEMPTS_PER_RUN,
    BUDGET_MAX_ATTEMPTS_PER_SCENE: process.env.BUDGET_MAX_ATTEMPTS_PER_SCENE,
    BUDGET_MAX_ATTEMPTS_PER_STAGE: process.env.BUDGET_MAX_ATTEMPTS_PER_STAGE,
    BUDGET_MAX_REPAIR_CYCLES: process.env.BUDGET_MAX_REPAIR_CYCLES,
    BUDGET_MAX_REPEATED_FAILURE_PER_SCENE_CLASS:
      process.env.BUDGET_MAX_REPEATED_FAILURE_PER_SCENE_CLASS,
    BUDGET_SOFT_LIMIT_RATIO: process.env.BUDGET_SOFT_LIMIT_RATIO,
    BUDGET_COST_CEILING_USD: process.env.BUDGET_COST_CEILING_USD,
    BUDGET_POLICY_JSON: process.env.BUDGET_POLICY_JSON,
    SCENE_IMAGE_PROVIDER: process.env.SCENE_IMAGE_PROVIDER,
    OPENAI_API_KEY: process.env.OPENAI_API_KEY,
    ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY,
    ANTHROPIC_MODEL: process.env.ANTHROPIC_MODEL,
    RUNWAY_API_KEY: process.env.RUNWAY_API_KEY,
    RUNWAY_MODEL: process.env.RUNWAY_MODEL,
    ELEVENLABS_API_KEY: process.env.ELEVENLABS_API_KEY,
    ELEVENLABS_VOICE_ID: process.env.ELEVENLABS_VOICE_ID,
    ELEVENLABS_MODEL: process.env.ELEVENLABS_MODEL,
    PIPELINE_MAX_SCENE_RETRIES: process.env.PIPELINE_MAX_SCENE_RETRIES,
    PAID_PROVIDER_GENERATION_ENABLED: process.env.PAID_PROVIDER_GENERATION_ENABLED,
    OPENAI_IMAGE_MODEL: process.env.OPENAI_IMAGE_MODEL,
    SCENE_IMAGE_MODE: process.env.SCENE_IMAGE_MODE,
    CORE_MEDIA_MODE: process.env.CORE_MEDIA_MODE,
    CHARACTER_CONSISTENCY_MODE: process.env.CHARACTER_CONSISTENCY_MODE,
    CHARACTER_CONSISTENCY_ENFORCE_COVERAGE: process.env.CHARACTER_CONSISTENCY_ENFORCE_COVERAGE,
    SCENE_IMAGE_REFERENCE_MODE: process.env.SCENE_IMAGE_REFERENCE_MODE,
    OPENAI_IMAGE_CONDITIONED_MODEL: process.env.OPENAI_IMAGE_CONDITIONED_MODEL,
    OPENAI_IMAGE_EDITS_SIZE: process.env.OPENAI_IMAGE_EDITS_SIZE,
    OPENAI_IMAGE_EDITS_QUALITY: process.env.OPENAI_IMAGE_EDITS_QUALITY,
    VISUAL_DRIFT_MODE: process.env.VISUAL_DRIFT_MODE,
    VISUAL_DRIFT_REF_MAX_HAMMING: process.env.VISUAL_DRIFT_REF_MAX_HAMMING,
    VISUAL_DRIFT_CHAIN_MAX_HAMMING: process.env.VISUAL_DRIFT_CHAIN_MAX_HAMMING,
    PERFORMANCE_VIDEO_PROVIDER: process.env.PERFORMANCE_VIDEO_PROVIDER,
    PERFORMANCE_VIDEO_MODE: process.env.PERFORMANCE_VIDEO_MODE,
    OPENAI_VIDEO_MODEL: process.env.OPENAI_VIDEO_MODEL,
    OPENAI_VIDEO_API_URL: process.env.OPENAI_VIDEO_API_URL,
    OPENAI_VIDEO_STATUS_API_URL: process.env.OPENAI_VIDEO_STATUS_API_URL,
    OPENAI_VIDEO_TIMEOUT_MS: process.env.OPENAI_VIDEO_TIMEOUT_MS,
    OPENAI_VIDEO_POLL_INTERVAL_MS: process.env.OPENAI_VIDEO_POLL_INTERVAL_MS,
  });
}

const _parsed = parseEnv();

export const serverEnv = {
  ..._parsed,
  /** When CORE_MEDIA_MODE is unset, inherit SCENE_IMAGE_MODE for a single policy knob. */
  effectiveCoreMediaMode: (_parsed.CORE_MEDIA_MODE ?? _parsed.SCENE_IMAGE_MODE) as "strict" | "fallback",
};

/** Paid provider calls require explicit authorization. There is no implicit test bypass. */
export function isPaidProviderGenerationEnabled(): boolean {
  return serverEnv.PAID_PROVIDER_GENERATION_ENABLED;
}

export function listenHost(): string {
  return serverEnv.API_HOST;
}

export function listenPort(): number {
  return serverEnv.API_PORT;
}

export function assetRootAbsolutePath(): string {
  return resolve(repoRoot, serverEnv.ASSET_ROOT);
}
