import type { FastifyInstance } from "fastify";
import { createReadStream } from "node:fs";
import { access, mkdir, unlink, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { basename, extname, relative, resolve } from "node:path";
import {
  CreateProjectBodySchema,
  PipelineRunDtoSchema,
  UpdateProjectBodySchema,
  type CreateProjectBody,
  type PipelineAdvanceTiming,
} from "@ai-drama/contracts";
import {
  nextStage,
  PIPELINE_STAGES,
  type PipelineStage,
} from "@ai-drama/pipeline";
import { prisma } from "../lib/prisma.js";
import {
  inFlightStageFromCheckpoint,
  initialCheckpoint,
  mergeAdvanceCheckpoint,
  mergeCompleteCheckpoint,
  mergeInFlightCheckpoint,
} from "../lib/pipeline-checkpoint.js";
import { toPipelineEventDto } from "../lib/event-mapper.js";
import { toEpisodeWithScenesDto } from "../lib/episode-mapper.js";
import { toProjectDto } from "../lib/project-mapper.js";
import { toStoryBlueprintDto } from "../lib/story-blueprint-mapper.js";
import { runPlanningForProject } from "../planning/run-planning.js";
import { runContinuityForProject } from "../continuity/run-continuity.js";
import { runScriptForProject } from "../script/run-script.js";
import { runScenePlanningForProject } from "../scene-planning/run-scene-planning.js";
import { toCharacterDto } from "../lib/character-mapper.js";
import { toLocationDto } from "../lib/location-mapper.js";
import { toSeriesStateDto } from "../lib/series-state-mapper.js";
import { toAssetDto } from "../lib/asset-mapper.js";
import { toSceneActiveAssetDto } from "../lib/scene-active-asset-mapper.js";
import { Prisma } from "@prisma/client";
import type { PipelineRun, PipelineStage as PrismaPipelineStage } from "@prisma/client";
import { runMediaGenerationForProject } from "../media-generation/run-media-generation.js";
import { runPerformanceGenerationForProject } from "../performance-video/run-performance-generation.js";
import { runAudioGenerationForProject } from "../audio-generation/run-audio-generation.js";
import { runSubtitleGenerationForProject } from "../subtitle-generation/run-subtitle-generation.js";
import { runAssemblyForProject } from "../assembly/run-assembly.js";
import { runValidationForProject } from "../validation/run-validation.js";
import { runRepairForProject } from "../repair/run-repair.js";
import { approvePaidAttempt, listPaidAttempts } from "../budget/paid-attempts.js";
import { assertStartingImageProvider } from "../performance-video/scene-starting-image.js";
import { getBudgetPolicy } from "../budget/budget-policy.js";
import { collectBudgetUsage, evaluateBudget } from "../budget/run-budget-check.js";
import { assetRootAbsolutePath } from "../config/env.js";
import { getPaidGenerationStatus, getProviderCapabilities } from "../providers/provider-capabilities.js";

function toRunDto(run: PipelineRun) {
  const dto = {
    id: run.id,
    projectId: run.projectId,
    currentStage: run.currentStage,
    status: run.status,
    checkpoint: run.checkpoint as Record<string, unknown> | null,
    errorMessage: run.errorMessage,
    startedAt: run.startedAt.toISOString(),
    updatedAt: run.updatedAt.toISOString(),
    completedAt: run.completedAt?.toISOString() ?? null,
  };
  return PipelineRunDtoSchema.parse(dto);
}

function advanceTiming(
  requestStarted: number,
  workDurationMs: number | null,
  workKind: PipelineAdvanceTiming["workKind"],
): PipelineAdvanceTiming {
  return {
    workDurationMs,
    workKind,
    totalDurationMs: Date.now() - requestStarted,
  };
}

function asObj(v: unknown): Record<string, unknown> | null {
  return v && typeof v === "object" && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : null;
}

type BudgetSnapshot = {
  budgetStatus: "healthy" | "at_risk" | "constrained" | "hard_stopped";
  attemptsThisRun: number;
  attemptsByStage: Record<string, number>;
  repairCyclesThisRun: number;
  estimatedCostUsd: number;
  estimatedCacheSavingsUsd: number;
  softWarnings: string[];
  hardStops: string[];
  blockedScenes: string[];
  blockedScenesObserved: string[];
  blockedSceneDetails: { sceneId: string; reason: string }[];
};

async function computeBudgetSnapshot(
  projectId: string,
  blockedSceneReasons: Map<string, string>,
): Promise<BudgetSnapshot> {
  const latestRun = await prisma.pipelineRun.findFirst({
    where: { projectId },
    orderBy: { startedAt: "desc" },
  });
  const budgetUsage = await collectBudgetUsage(projectId, latestRun?.id);
  const budgetDecision = evaluateBudget(
    budgetUsage,
    getBudgetPolicy(),
    "repair",
  );
  const blockedSceneSet = new Set<string>(budgetDecision.blockedScenes);
  for (const sceneId of blockedSceneReasons.keys()) blockedSceneSet.add(sceneId);
  const budgetStatus: BudgetSnapshot["budgetStatus"] =
    budgetDecision.hardStops.length > 0
      ? "hard_stopped"
      : blockedSceneSet.size > 0
        ? "constrained"
        : budgetDecision.softWarnings.length > 0
          ? "at_risk"
          : "healthy";
  return {
    budgetStatus,
    attemptsThisRun: budgetUsage.attemptsThisRun,
    attemptsByStage: budgetUsage.attemptsByStage,
    repairCyclesThisRun: budgetUsage.repairCyclesThisRun,
    estimatedCostUsd: budgetUsage.estimatedCostUsd,
    estimatedCacheSavingsUsd: budgetUsage.estimatedCacheSavingsUsd,
    softWarnings: budgetDecision.softWarnings,
    hardStops: budgetDecision.hardStops,
    blockedScenes: budgetDecision.blockedScenes,
    blockedScenesObserved: [...blockedSceneSet],
    blockedSceneDetails: [...blockedSceneSet].map((sceneId) => ({
      sceneId,
      reason: blockedSceneReasons.get(sceneId) ?? "budget_policy_block",
    })),
  };
}

export async function registerProjectRoutes(app: FastifyInstance) {
  app.get("/providers/capabilities", async () => ({
    providers: getProviderCapabilities(),
    paidGeneration: getPaidGenerationStatus(),
  }));

  app.post<{ Body: CreateProjectBody }>("/projects", async (req, reply) => {
    const body = CreateProjectBodySchema.parse(req.body);
    const project = await prisma.project.create({
      data: {
        title: body.title,
        sourceStory: body.sourceStory,
        sourceLanguage: body.sourceLanguage,
        targetLanguage: body.targetLanguage,
        mode: body.mode,
        stylePreset: body.stylePreset,
        targetDurationSec: body.targetDurationSec ?? null,
        autoPartsEnabled: body.autoPartsEnabled ?? false,
        ...(body.outputPipeline ? { outputPipeline: body.outputPipeline } : {}),
        ...(body.performanceProfile !== undefined && body.performanceProfile !== null
          ? { performanceProfile: body.performanceProfile as object }
          : {}),
        ...(body.providerSelections !== undefined
          ? { providerSelections: body.providerSelections as object }
          : {}),
        status: "draft",
      },
    });
    reply.code(201);
    return { project: toProjectDto(project) };
  });

  app.get("/projects", async () => {
    const rows = await prisma.project.findMany({ orderBy: { updatedAt: "desc" } });
    return { projects: rows.map(toProjectDto) };
  });

  app.get<{ Params: { id: string } }>(
    "/projects/:id/blueprint",
    async (req, reply) => {
      const project = await prisma.project.findUnique({ where: { id: req.params.id } });
      if (!project) {
        reply.code(404);
        return { error: "Project not found" };
      }
      const bp = await prisma.storyBlueprint.findUnique({
        where: { projectId: project.id },
      });
      return { blueprint: bp ? toStoryBlueprintDto(bp) : null };
    },
  );

  app.get<{ Params: { id: string } }>(
    "/projects/:id/characters",
    async (req, reply) => {
      const project = await prisma.project.findUnique({ where: { id: req.params.id } });
      if (!project) {
        reply.code(404);
        return { error: "Project not found" };
      }
      const rows = await prisma.character.findMany({
        where: { projectId: project.id },
        orderBy: { name: "asc" },
      });
      return { characters: rows.map(toCharacterDto) };
    },
  );

  app.post<{
    Params: { id: string; characterId: string };
    Body: { fileName: string; mimeType: string; dataBase64: string };
  }>(
    "/projects/:id/characters/:characterId/references",
    { bodyLimit: 6 * 1024 * 1024 },
    async (req, reply) => {
      const project = await prisma.project.findUnique({ where: { id: req.params.id } });
      if (!project) {
        reply.code(404);
        return { error: "Project not found" };
      }
      const character = await prisma.character.findFirst({
        where: { id: req.params.characterId, projectId: project.id },
      });
      if (!character) {
        reply.code(404);
        return { error: "Character not found" };
      }

      const { fileName, mimeType, dataBase64 } = req.body ?? {};
      const extensions: Record<string, string> = {
        "image/png": "png",
        "image/jpeg": "jpg",
        "image/webp": "webp",
      };
      const extension = extensions[mimeType];
      if (!extension || typeof dataBase64 !== "string" || !/^[A-Za-z0-9+/]+={0,2}$/.test(dataBase64)) {
        reply.code(400);
        return { error: "Upload a PNG, JPEG, or WebP character reference image" };
      }
      const bytes = Buffer.from(dataBase64, "base64");
      if (
        bytes.length === 0 ||
        bytes.length > 3_800_000 ||
        bytes.toString("base64") !== dataBase64 ||
        (mimeType === "image/png" && !(bytes[0] === 0x89 && bytes.subarray(1, 4).toString() === "PNG")) ||
        (mimeType === "image/jpeg" && !(bytes[0] === 0xff && bytes[1] === 0xd8)) ||
        (mimeType === "image/webp" &&
          !(bytes.subarray(0, 4).toString() === "RIFF" && bytes.subarray(8, 12).toString() === "WEBP"))
      ) {
        reply.code(400);
        return { error: "Image content is invalid or exceeds the 3.8 MB upload limit" };
      }
      const existingReferenceIds = Array.isArray(character.referenceAssetIds)
        ? character.referenceAssetIds.filter((value): value is string => typeof value === "string")
        : [];
      if (existingReferenceIds.length >= 8) {
        reply.code(409);
        return { error: "A character can have at most 8 reference images" };
      }

      const safeName = basename(typeof fileName === "string" ? fileName : "reference").slice(0, 120);
      const root = assetRootAbsolutePath();
      const dir = resolve(root, project.id, "character-references");
      const absolutePath = resolve(dir, `${character.id}-${randomUUID()}.${extension}`);
      await mkdir(dir, { recursive: true });
      await writeFile(absolutePath, bytes, { flag: "wx" });

      try {
        const asset = await prisma.$transaction(async (tx) => {
          const version =
            (await tx.asset.count({
              where: {
                projectId: project.id,
                ownerType: "character",
                ownerId: character.id,
                assetType: "character_portrait",
              },
            })) + 1;
          const created = await tx.asset.create({
            data: {
              projectId: project.id,
              ownerType: "character",
              ownerId: character.id,
              assetType: "character_portrait",
              uri: `asset:///${relative(resolve(root), absolutePath).replace(/\\/g, "/")}`,
              version,
              status: "ready",
              metadata: {
                source: "user_reference_upload",
                originalFileName: safeName,
                mimeType,
                bytes: bytes.length,
              },
            },
          });
          await tx.character.update({
            where: { id: character.id },
            data: { referenceAssetIds: [...existingReferenceIds, created.id] },
          });
          return created;
        });
        reply.code(201);
        return { asset: toAssetDto(asset) };
      } catch (error) {
        await unlink(absolutePath).catch(() => {});
        throw error;
      }
    },
  );

  app.get<{ Params: { id: string } }>(
    "/projects/:id/locations",
    async (req, reply) => {
      const project = await prisma.project.findUnique({ where: { id: req.params.id } });
      if (!project) {
        reply.code(404);
        return { error: "Project not found" };
      }
      const rows = await prisma.location.findMany({
        where: { projectId: project.id },
        orderBy: { name: "asc" },
      });
      return { locations: rows.map(toLocationDto) };
    },
  );

  app.get<{ Params: { id: string } }>(
    "/projects/:id/series-state",
    async (req, reply) => {
      const project = await prisma.project.findUnique({ where: { id: req.params.id } });
      if (!project) {
        reply.code(404);
        return { error: "Project not found" };
      }
      const ss = await prisma.seriesState.findUnique({
        where: { projectId: project.id },
      });
      return { seriesState: ss ? toSeriesStateDto(ss) : null };
    },
  );

  app.get<{ Params: { id: string } }>("/projects/:id", async (req, reply) => {
    const project = await prisma.project.findUnique({ where: { id: req.params.id } });
    if (!project) {
      reply.code(404);
      return { error: "Project not found" };
    }
    return { project: toProjectDto(project) };
  });

  app.patch<{ Params: { id: string }; Body: unknown }>(
    "/projects/:id",
    async (req, reply) => {
      const body = UpdateProjectBodySchema.parse(req.body);
      const exists = await prisma.project.findUnique({ where: { id: req.params.id } });
      if (!exists) {
        reply.code(404);
        return { error: "Project not found" };
      }
      const project = await prisma.project.update({
        where: { id: req.params.id },
         data: body as Prisma.ProjectUpdateInput,
      });
      return { project: toProjectDto(project) };
    },
  );

  app.get<{ Params: { id: string } }>(
    "/projects/:id/episodes",
    async (req, reply) => {
      const project = await prisma.project.findUnique({ where: { id: req.params.id } });
      if (!project) {
        reply.code(404);
        return { error: "Project not found" };
      }
      const episodes = await prisma.episode.findMany({
        where: { projectId: project.id },
        orderBy: { partNumber: "asc" },
        include: { scenes: { orderBy: { sceneNumber: "asc" } } },
      });
      return {
        episodes: episodes.map(toEpisodeWithScenesDto),
      };
    },
  );

  app.get<{
    Params: { id: string };
    Querystring: { ownerType?: string; ownerId?: string; assetType?: string };
  }>("/projects/:id/assets", async (req, reply) => {
    const project = await prisma.project.findUnique({ where: { id: req.params.id } });
    if (!project) {
      reply.code(404);
      return { error: "Project not found" };
    }
    const assets = await prisma.asset.findMany({
      where: {
        projectId: project.id,
        ...(req.query.ownerType ? { ownerType: req.query.ownerType as never } : {}),
        ...(req.query.ownerId ? { ownerId: req.query.ownerId } : {}),
        ...(req.query.assetType ? { assetType: req.query.assetType as never } : {}),
      },
      orderBy: [{ createdAt: "desc" }],
    });
    return { assets: assets.map(toAssetDto) };
  });

  /** Stream local `asset:///` files (scene stills, etc.) for UI preview. */
  app.get<{ Params: { id: string; assetId: string } }>(
    "/projects/:id/assets/:assetId/file",
    async (req, reply) => {
      const project = await prisma.project.findUnique({ where: { id: req.params.id } });
      if (!project) {
        reply.code(404);
        return { error: "Project not found" };
      }
      const asset = await prisma.asset.findFirst({
        where: { id: req.params.assetId, projectId: project.id },
      });
      if (!asset) {
        reply.code(404);
        return { error: "Asset not found" };
      }
      if (asset.uri.startsWith("http://") || asset.uri.startsWith("https://")) {
        return reply.redirect(asset.uri);
      }
      if (!asset.uri.startsWith("asset:///")) {
        reply.code(400);
        return { error: "Unsupported asset URI" };
      }
      const rel = asset.uri.slice("asset:///".length);
      const root = assetRootAbsolutePath();
      const abs = resolve(root, rel);
      if (!abs.startsWith(resolve(root))) {
        reply.code(400);
        return { error: "Invalid asset path" };
      }
      try {
        await access(abs);
      } catch {
        reply.code(404);
        return { error: "File missing on disk" };
      }
      const ext = extname(abs).toLowerCase();
      const ct =
        ext === ".png"
          ? "image/png"
          : ext === ".webp"
            ? "image/webp"
            : ext === ".svg"
              ? "image/svg+xml"
              : "application/octet-stream";
      reply.header("Content-Type", ct);
      reply.header("Cache-Control", "private, max-age=3600");
      return reply.send(createReadStream(abs));
    },
  );

  app.get<{ Params: { id: string; assetId: string } }>(
    "/projects/:id/exports/:assetId/download",
    async (req, reply) => {
      const project = await prisma.project.findUnique({ where: { id: req.params.id } });
      if (!project) {
        reply.code(404);
        return { error: "Project not found" };
      }
      const asset = await prisma.asset.findFirst({
        where: {
          id: req.params.assetId,
          projectId: project.id,
          assetType: "final_mp4",
        },
      });
      if (!asset) {
        reply.code(404);
        return { error: "Export asset not found" };
      }
      if (asset.uri.startsWith("http://") || asset.uri.startsWith("https://")) {
        return reply.redirect(asset.uri);
      }
      if (!asset.uri.startsWith("asset:///")) {
        reply.code(400);
        return { error: "Unsupported export URI scheme" };
      }
      const rel = asset.uri.slice("asset:///".length);
      const root = assetRootAbsolutePath();
      const abs = resolve(root, rel);
      if (!abs.startsWith(resolve(root))) {
        reply.code(400);
        return { error: "Invalid export path" };
      }
      try {
        await access(abs);
      } catch {
        reply.code(404);
        return { error: "Export file missing on disk" };
      }
      const filename = basename(abs);
      reply.header("Content-Type", "video/mp4");
      reply.header("Content-Disposition", `attachment; filename="${filename}"`);
      return reply.send(createReadStream(abs));
    },
  );

  app.get<{ Params: { id: string } }>(
    "/projects/:id/scene-active-assets",
    async (req, reply) => {
      const project = await prisma.project.findUnique({ where: { id: req.params.id } });
      if (!project) {
        reply.code(404);
        return { error: "Project not found" };
      }
      const rows = await prisma.sceneActiveAsset.findMany({
        where: {
          scene: { episode: { projectId: project.id } },
        },
        orderBy: [{ updatedAt: "desc" }],
      });
      return { sceneActiveAssets: rows.map(toSceneActiveAssetDto) };
    },
  );

  app.get<{
    Params: { id: string };
    Querystring: { runId?: string; limit?: string };
  }>("/projects/:id/pipeline/events", async (req, reply) => {
    const project = await prisma.project.findUnique({ where: { id: req.params.id } });
    if (!project) {
      reply.code(404);
      return { error: "Project not found" };
    }
    const runId = req.query.runId;
    const limit = Math.min(Math.max(Number(req.query.limit) || 200, 1), 500);
    const events = await prisma.pipelineEvent.findMany({
      where: {
        projectId: project.id,
        ...(runId ? { runId } : {}),
      },
      orderBy: { createdAt: "asc" },
      take: limit,
    });
    return { events: events.map(toPipelineEventDto) };
  });

  app.get<{ Params: { id: string } }>(
    "/projects/:id/validation-results",
    async (req, reply) => {
      const project = await prisma.project.findUnique({ where: { id: req.params.id } });
      if (!project) {
        reply.code(404);
        return { error: "Project not found" };
      }
      const results = await prisma.validationResult.findMany({
        where: { projectId: project.id },
        orderBy: { createdAt: "desc" },
        take: 200,
      });
      return { results };
    },
  );

  app.get<{ Params: { id: string } }>(
    "/projects/:id/budget",
    async (req, reply) => {
      const project = await prisma.project.findUnique({ where: { id: req.params.id } });
      if (!project) {
        reply.code(404);
        return { error: "Project not found" };
      }
      const events = await prisma.pipelineEvent.findMany({
        where: { projectId: project.id },
        orderBy: { createdAt: "desc" },
        take: 5000,
      });
      const blockedReasons = new Map<string, string>();
      for (const ev of events) {
        const p = asObj(ev.payload);
        if (p && typeof p.sceneId === "string" && p.sceneId) {
          const hardStops = Array.isArray(p.hardStops)
            ? p.hardStops.filter((x): x is string => typeof x === "string")
            : [];
          if (hardStops.length > 0) blockedReasons.set(p.sceneId, hardStops.join(", "));
        }
      }
      const budget = await computeBudgetSnapshot(project.id, blockedReasons);
      return { budget };
    },
  );

  app.get<{ Params: { id: string } }>(
    "/projects/:id/diagnostics",
    async (req, reply) => {
      const project = await prisma.project.findUnique({ where: { id: req.params.id } });
      if (!project) {
        reply.code(404);
        return { error: "Project not found" };
      }

      const [events, validations, assets] = await Promise.all([
        prisma.pipelineEvent.findMany({
          where: { projectId: project.id },
          orderBy: { createdAt: "desc" },
          take: 5000,
        }),
        prisma.validationResult.findMany({
          where: { projectId: project.id },
          orderBy: { createdAt: "desc" },
          take: 5000,
        }),
        prisma.asset.findMany({
          where: { projectId: project.id },
          orderBy: { createdAt: "desc" },
          take: 5000,
        }),
      ]);

      const stageDurationTotalsMs: Record<string, number> = {};
      const retryBudgetExhaustedCountByStage: Record<string, number> = {};
      const rerouteCountsByStage: Record<string, number> = {};
      let manualRepairInvocationCount = 0;
      let autoRepairTriggerCount = 0;
      let autoRepairResolvedCount = 0;
      let repairEventCount = 0;
      let cacheHitCount = 0;
      const budgetBlockedSceneReasons = new Map<string, string>();
      let assemblySegmentRenderDurationTotalMs = 0;
      let assemblyConcatPreflightFailureCount = 0;
      let assemblyTransitionGraphFailureCount = 0;
      let assemblyFinalOutputValidationFailureCount = 0;
      let assemblySegmentCacheHitCount = 0;
      let assemblyMixedAudioCacheHitCount = 0;
      let assemblySegmentFreshCount = 0;
      const assemblyRunState = new Map<string, { hadFailure: boolean; succeededAfterFailure: boolean }>();
      const mediaProviderFailureCountsByCode: Record<string, number> = {};
      const coreMediaFailureCountsByCode: Record<string, number> = {};

      for (const ev of events) {
        const p = asObj(ev.payload);
        if (p && typeof p.durationMs === "number") {
          stageDurationTotalsMs[ev.stage] = (stageDurationTotalsMs[ev.stage] ?? 0) + p.durationMs;
        }
        if (ev.stage === "repair") {
          repairEventCount += 1;
          if (p && p.trigger === "manual") manualRepairInvocationCount += 1;
          if (p && p.retryBudgetExhausted === true) {
            const s = typeof p.targetStage === "string" ? p.targetStage : "unknown";
            retryBudgetExhaustedCountByStage[s] =
              (retryBudgetExhaustedCountByStage[s] ?? 0) + 1;
          }
          if (p && typeof p.rerouteStage === "string" && p.rerouteStage.length > 0) {
            rerouteCountsByStage[p.rerouteStage] = (rerouteCountsByStage[p.rerouteStage] ?? 0) + 1;
          }
        }
        if (ev.stage === "validation" && p && p.repairTriggered === true) {
          autoRepairTriggerCount += 1;
          const rr = asObj(p.repairResult);
          if (rr && rr.remainingFailures === 0) autoRepairResolvedCount += 1;
        }
        if (p && p.cacheHit === true) cacheHitCount += 1;
        if (
          ev.stage === "media_generation" &&
          p &&
          typeof p.mediaFailureCode === "string" &&
          p.mediaFailureCode.length > 0
        ) {
          const c = p.mediaFailureCode;
          mediaProviderFailureCountsByCode[c] = (mediaProviderFailureCountsByCode[c] ?? 0) + 1;
        }
        if (
          p &&
          typeof p.coreFailureCode === "string" &&
          p.coreFailureCode.length > 0 &&
          (ev.stage === "audio_generation" ||
            ev.stage === "subtitle_generation" ||
            ev.stage === "assembly" ||
            ev.stage === "media_generation")
        ) {
          const c = p.coreFailureCode;
          coreMediaFailureCountsByCode[c] = (coreMediaFailureCountsByCode[c] ?? 0) + 1;
        }
        if (ev.stage === "assembly") {
          const runKey = ev.runId ?? `project:${project.id}`;
          if (!assemblyRunState.has(runKey)) {
            assemblyRunState.set(runKey, { hadFailure: false, succeededAfterFailure: false });
          }
          const st = assemblyRunState.get(runKey)!;
          if (ev.level === "warn" || ev.level === "error") st.hadFailure = true;
          if (ev.level === "info" && ev.message.startsWith("Assembly completed") && st.hadFailure) {
            st.succeededAfterFailure = true;
          }
          if (ev.message === "Scene segment rendered" && p && typeof p.durationMs === "number") {
            assemblySegmentRenderDurationTotalMs += p.durationMs;
            assemblySegmentFreshCount += 1;
          }
          if (ev.message === "Scene segment cache hit reused") {
            assemblySegmentCacheHitCount += 1;
          }
          if (
            ev.message === "Episode concat failed" &&
            p &&
            typeof p.failureReason === "string"
          ) {
            const fr = p.failureReason;
            if (fr.includes("concat_preflight_failure:")) {
              assemblyConcatPreflightFailureCount += 1;
            }
            if (
              fr.includes("xfade") ||
              fr.includes("acrossfade") ||
              fr.includes("concat_graph_failure:")
            ) {
              assemblyTransitionGraphFailureCount += 1;
            }
          }
          if (ev.message === "Final output validation failed") {
            assemblyFinalOutputValidationFailureCount += 1;
          }
          if (p && Array.isArray(p.failures)) {
            for (const f of p.failures) {
              const fo = asObj(f);
              if (!fo || typeof fo.reason !== "string") continue;
              const reason = fo.reason;
              if (reason.includes("concat_preflight_failure:")) {
                assemblyConcatPreflightFailureCount += 1;
              }
              if (reason.startsWith("concat_graph_failure:")) {
                assemblyTransitionGraphFailureCount += 1;
              }
              if (reason.startsWith("final_output_validation_failure:")) {
                assemblyFinalOutputValidationFailureCount += 1;
              }
            }
          }
        }
        if (p && typeof p.sceneId === "string" && p.sceneId) {
          const hardStops = Array.isArray(p.hardStops)
            ? p.hardStops.filter((x): x is string => typeof x === "string")
            : [];
          if (hardStops.length > 0) {
            budgetBlockedSceneReasons.set(p.sceneId, hardStops.join(", "));
          }
        }
      }

      const failureCountsByClass: Record<string, number> = {};
      for (const v of validations) {
        if (v.passFail !== "fail") continue;
        const k = v.failureType ?? "unknown";
        failureCountsByClass[k] = (failureCountsByClass[k] ?? 0) + 1;
      }

      function validationCheckFailed(checksJson: unknown, name: string): boolean {
        const arr = Array.isArray(checksJson) ? checksJson : [];
        return arr.some(
          (c) =>
            c &&
            typeof c === "object" &&
            (c as Record<string, unknown>).name === name &&
            (c as Record<string, unknown>).pass === false,
        );
      }
      let phase12HookFailures = 0;
      let phase12SyncMismatchWarnings = 0;
      let phase12AudioPerfFailures = 0;
      const soundtrackCueDistribution: Record<string, number> = {};
      const ambientCueDistribution: Record<string, number> = {};
      for (const v of validations) {
        if (v.ownerType !== "scene") continue;
        if (validationCheckFailed(v.checks, "hook_performance")) phase12HookFailures += 1;
        if (validationCheckFailed(v.checks, "subtitle_duration_vs_audio_plan")) {
          phase12SyncMismatchWarnings += 1;
        }
        if (
          validationCheckFailed(v.checks, "voice_profile_map_present") ||
          validationCheckFailed(v.checks, "audio_layer_plan_present") ||
          validationCheckFailed(v.checks, "spoken_script_echo")
        ) {
          phase12AudioPerfFailures += 1;
        }
      }
      let visualDriftFailedChecks = 0;
      let visualDriftChecksObserved = 0;
      for (const v of validations) {
        if (v.ownerType !== "scene") continue;
        const arr = Array.isArray(v.checks) ? v.checks : [];
        for (const c of arr) {
          if (!c || typeof c !== "object") continue;
          const rec = c as Record<string, unknown>;
          const name = rec.name;
          if (typeof name === "string" && name.startsWith("visual_drift_")) {
            visualDriftChecksObserved += 1;
            if (rec.pass === false) visualDriftFailedChecks += 1;
          }
        }
      }
      let performanceValidationFailedChecks = 0;
      let performanceValidationObserved = 0;
      const perfCheckNames = new Set([
        "active_scene_performance_video_ready",
        "performance_clip_valid",
        "performance_plan_present",
        "performance_environment_continuity",
        "speaking_sync_audio_vs_plan_duration",
        "speaking_sync_performance_clip_vs_audio",
        "speaking_sync_audio_present",
      ]);
      for (const v of validations) {
        if (v.ownerType !== "scene") continue;
        const arr = Array.isArray(v.checks) ? v.checks : [];
        for (const c of arr) {
          if (!c || typeof c !== "object") continue;
          const rec = c as Record<string, unknown>;
          const name = rec.name;
          if (typeof name === "string" && perfCheckNames.has(name)) {
            performanceValidationObserved += 1;
            if (rec.pass === false) performanceValidationFailedChecks += 1;
          }
        }
      }
      for (const a of assets) {
        if (a.assetType !== "audio_mix" || a.status !== "ready") continue;
        const m = asObj(a.metadata);
        const st = m && typeof m.soundtrackCue === "object" && m.soundtrackCue !== null
          ? asObj(m.soundtrackCue as object)
          : null;
        const sid = st && typeof st.id === "string" ? st.id : "unknown";
        soundtrackCueDistribution[sid] = (soundtrackCueDistribution[sid] ?? 0) + 1;
        const am = m && typeof m.ambientCue === "object" && m.ambientCue !== null
          ? asObj(m.ambientCue as object)
          : null;
        const aid = am && typeof am.id === "string" ? am.id : "unknown";
        ambientCueDistribution[aid] = (ambientCueDistribution[aid] ?? 0) + 1;
      }

      const retryHeavyScenesMap: Record<string, number> = {};
      for (const a of assets) {
        if (a.ownerType !== "scene") continue;
        const m = asObj(a.metadata);
        const attempt = m && typeof m.generationAttempt === "number" ? m.generationAttempt : 0;
        const failed = a.status === "failed" ? 1 : 0;
        retryHeavyScenesMap[a.ownerId] = Math.max(
          retryHeavyScenesMap[a.ownerId] ?? 0,
          attempt + failed,
        );
      }
      const topRetryHeavyScenes = Object.entries(retryHeavyScenesMap)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 10)
        .map(([sceneId, retryScore]) => ({ sceneId, retryScore }));

      const providerModelDistribution: Record<string, number> = {};
      let freshGenerationCount = 0;
      for (const a of assets) {
        const m = asObj(a.metadata);
        const source = m && typeof m.generationSource === "string" ? m.generationSource : null;
        const model = m && typeof m.generationModel === "string" ? m.generationModel : null;
        if (source || model) {
          const key = `${source ?? "unknown"}:${model ?? "unknown"}`;
          providerModelDistribution[key] = (providerModelDistribution[key] ?? 0) + 1;
        }
        if (
          a.status === "ready" &&
          (a.assetType === "scene_still" ||
            a.assetType === "scene_performance_video" ||
            a.assetType === "audio_mix" ||
            a.assetType === "scene_mixed_audio" ||
            a.assetType === "subtitle_track")
        ) {
          freshGenerationCount += 1;
        }
      }

      const automaticRepairSuccessRate =
        autoRepairTriggerCount > 0 ? autoRepairResolvedCount / autoRepairTriggerCount : null;
      const assemblyRetryRuns = [...assemblyRunState.values()].filter((v) => v.hadFailure).length;
      const assemblyRetrySucceeded = [...assemblyRunState.values()].filter(
        (v) => v.succeededAfterFailure,
      ).length;
      const assemblyRetrySuccessRate =
        assemblyRetryRuns > 0 ? assemblyRetrySucceeded / assemblyRetryRuns : null;
      const assemblySegmentCacheHitRate =
        assemblySegmentCacheHitCount + assemblySegmentFreshCount > 0
          ? assemblySegmentCacheHitCount /
            (assemblySegmentCacheHitCount + assemblySegmentFreshCount)
          : null;
      const budget = await computeBudgetSnapshot(project.id, budgetBlockedSceneReasons);

      return {
        diagnostics: {
          stageDurationTotalsMs,
          failureCountsByClass,
          repairFrequency: repairEventCount,
          retryBudgetExhaustedCountByStage,
          topRetryHeavyScenes,
          providerModelDistribution,
          cacheStats: {
            cacheHitCount,
            freshGenerationCount,
          },
          mediaProviderFailureCountsByCode,
          coreMediaFailureCountsByCode,
          visualDriftDiagnostics: {
            failedChecks: visualDriftFailedChecks,
            checksObserved: visualDriftChecksObserved,
          },
          performanceVideoDiagnostics: {
            failedChecks: performanceValidationFailedChecks,
            checksObserved: performanceValidationObserved,
          },
          rerouteCountsByStage,
          automaticRepairSuccessRate,
          manualRepairInvocationCount,
          assemblyDiagnostics: {
            segmentRenderDurationTotalMs: assemblySegmentRenderDurationTotalMs,
            concatPreflightFailureCount: assemblyConcatPreflightFailureCount,
            transitionGraphFailureCount: assemblyTransitionGraphFailureCount,
            finalOutputValidationFailureCount: assemblyFinalOutputValidationFailureCount,
            segmentCacheHitRate: assemblySegmentCacheHitRate,
            mixedAudioCacheHitCount: assemblyMixedAudioCacheHitCount,
            assemblyRetrySuccessRate,
          },
          phase12Diagnostics: {
            hookValidationFailures: phase12HookFailures,
            syncMismatchWarnings: phase12SyncMismatchWarnings,
            audioPerformanceCheckFailures: phase12AudioPerfFailures,
            soundtrackCueDistribution,
            ambientCueDistribution,
          },
          budget,
        },
      };
    },
  );

  app.post<{ Params: { id: string } }>(
    "/projects/:id/pipeline/cancel",
    async (req, reply) => {
      const project = await prisma.project.findUnique({ where: { id: req.params.id } });
      if (!project) {
        reply.code(404);
        return { error: "Project not found" };
      }
      const run = await prisma.pipelineRun.findFirst({
        where: { projectId: project.id, status: "running" },
        orderBy: { startedAt: "desc" },
      });
      if (!run) {
        reply.code(404);
        return { error: "No running pipeline to cancel" };
      }
      await prisma.pipelineRun.update({
        where: { id: run.id },
        data: {
          status: "cancelled",
          completedAt: new Date(),
          errorMessage: "Cancelled by user",
        },
      });
      await prisma.project.update({
        where: { id: project.id },
        data: { status: "paused" },
      });
      await prisma.pipelineEvent.create({
        data: {
          projectId: project.id,
          runId: run.id,
          stage: run.currentStage,
          level: "warn",
          message: "Pipeline cancelled",
        },
      });
      return { ok: true, runId: run.id };
    },
  );

  app.post<{ Params: { id: string } }>(
    "/projects/:id/pipeline/retry-media",
    async (req, reply) => {
      const project = await prisma.project.findUnique({ where: { id: req.params.id } });
      if (!project) {
        reply.code(404);
        return { error: "Project not found" };
      }
      const run = await prisma.pipelineRun.findFirst({
        where: { projectId: project.id, status: "running" },
        orderBy: { startedAt: "desc" },
      });
      if (!run) {
        reply.code(404);
        return { error: "No running pipeline for this project" };
      }
      const started = Date.now();
      try {
        const mediaResult = await runMediaGenerationForProject(project.id, {
          onlyFailedScenes: true,
          runId: run.id,
        });
        const durationMs = Date.now() - started;
        await prisma.pipelineEvent.create({
          data: {
            projectId: project.id,
            runId: run.id,
            stage: "media_generation",
            level: mediaResult.failures.length ? "warn" : "info",
            message: mediaResult.failures.length
              ? `Retry media completed with ${mediaResult.failures.length} remaining failures`
              : "Retry media completed successfully",
            payload: {
              onlyFailedScenes: true,
              sceneCount: mediaResult.sceneCount,
              assetCount: mediaResult.assetCount,
              source: mediaResult.source,
              failures: mediaResult.failures,
              durationMs,
            },
          },
        });
        return {
          ok: mediaResult.failures.length === 0,
          retriedFailedScenesOnly: true,
          sceneCount: mediaResult.sceneCount,
          assetCount: mediaResult.assetCount,
          failures: mediaResult.failures,
          durationMs,
        };
      } catch (e) {
        reply.code(400);
        return {
          error: e instanceof Error ? e.message : "Retry media failed",
        };
      }
    },
  );

  app.post<{ Params: { id: string } }>(
    "/projects/:id/pipeline/retry-audio",
    async (req, reply) => {
      const project = await prisma.project.findUnique({ where: { id: req.params.id } });
      if (!project) {
        reply.code(404);
        return { error: "Project not found" };
      }
      const run = await prisma.pipelineRun.findFirst({
        where: { projectId: project.id, status: "running" },
        orderBy: { startedAt: "desc" },
      });
      if (!run) {
        reply.code(404);
        return { error: "No running pipeline for this project" };
      }
      const started = Date.now();
      try {
        const audioResult = await runAudioGenerationForProject(project.id, {
          onlyFailedScenes: true,
          runId: run.id,
        });
        const durationMs = Date.now() - started;
        await prisma.pipelineEvent.create({
          data: {
            projectId: project.id,
            runId: run.id,
            stage: "audio_generation",
            level: audioResult.failures.length ? "warn" : "info",
            message: audioResult.failures.length
              ? `Retry audio completed with ${audioResult.failures.length} remaining failures`
              : "Retry audio completed successfully",
            payload: {
              onlyFailedScenes: true,
              sceneCount: audioResult.sceneCount,
              assetCount: audioResult.assetCount,
              source: audioResult.source,
              failures: audioResult.failures,
              durationMs,
            },
          },
        });
        return {
          ok: audioResult.failures.length === 0,
          retriedFailedScenesOnly: true,
          sceneCount: audioResult.sceneCount,
          assetCount: audioResult.assetCount,
          failures: audioResult.failures,
          durationMs,
        };
      } catch (e) {
        reply.code(400);
        return {
          error: e instanceof Error ? e.message : "Retry audio failed",
        };
      }
    },
  );

  app.post<{ Params: { id: string } }>(
    "/projects/:id/pipeline/repair",
    async (req, reply) => {
      const project = await prisma.project.findUnique({ where: { id: req.params.id } });
      if (!project) {
        reply.code(404);
        return { error: "Project not found" };
      }
      const run = await prisma.pipelineRun.findFirst({
        where: { projectId: project.id },
        orderBy: { startedAt: "desc" },
      });

      const started = Date.now();
      try {
        const repairResult = await runRepairForProject(project.id, "manual", run?.id);
        const durationMs = Date.now() - started;
        await prisma.pipelineEvent.create({
          data: {
            projectId: project.id,
            ...(run ? { runId: run.id } : {}),
            stage: "repair",
            level: repairResult.triggeredCount > 0 ? "warn" : "info",
            message:
              repairResult.triggeredCount > 0
                ? `Manual repair triggered (${repairResult.triggeredCount} validations)`
                : "Manual repair found nothing to repair",
            payload: {
              trigger: "manual",
              durationMs,
              ...repairResult,
            },
          },
        });
        return {
          ok: repairResult.remainingFailures === 0,
          ...repairResult,
          durationMs,
        };
      } catch (e) {
        reply.code(400);
        return {
          error: e instanceof Error ? e.message : "Manual repair failed",
        };
      }
    },
  );

  app.get<{ Params: { id: string } }>("/projects/:id/paid-attempts", async (req) =>
    listPaidAttempts(req.params.id),
  );

  app.post<{ Params: { id: string }; Body: { scopeId?: string; capability?: string } }>(
    "/projects/:id/paid-attempts/approve",
    async (req, reply) => {
      const { scopeId, capability } = req.body ?? {};
      if (!scopeId || !capability || !(await approvePaidAttempt(req.params.id, scopeId, capability))) {
        reply.code(400);
        return { error: "Nothing is waiting for approval for that scene and step" };
      }
      return listPaidAttempts(req.params.id);
    },
  );

  app.post<{ Params: { id: string } }>(
    "/projects/:id/pipeline/start",
    async (req, reply) => {
      const project = await prisma.project.findUnique({ where: { id: req.params.id } });
      if (!project) {
        reply.code(404);
        return { error: "Project not found" };
      }

      const active = await prisma.pipelineRun.findFirst({
        where: { projectId: project.id, status: { in: ["pending", "running"] } },
      });
      if (active) {
        reply.code(409);
        return { error: "Pipeline already active for this project", run: toRunDto(active) };
      }

      const video = (project.providerSelections as { video?: string } | null)?.video;
      if (project.outputPipeline === "performance_video" && (video === "runway" || video === "openai")) {
        try {
          assertStartingImageProvider(project.providerSelections);
        } catch (error) {
          reply.code(400);
          return { error: (error as Error).message };
        }
      }

      const run = await prisma.pipelineRun.create({
        data: {
          projectId: project.id,
          currentStage: "intake",
          status: "running",
          checkpoint: initialCheckpoint(),
        },
      });

      await prisma.project.update({
        where: { id: project.id },
        data: { status: "running" },
      });

      await prisma.pipelineEvent.create({
        data: {
          projectId: project.id,
          runId: run.id,
          stage: run.currentStage,
          level: "info",
          message: "Pipeline started",
          payload: { stage: run.currentStage },
        },
      });

      return { run: toRunDto(run) };
    },
  );

  app.post<{ Params: { id: string } }>(
    "/projects/:id/pipeline/advance",
    async (req, reply) => {
      const requestStarted = Date.now();
      let workDurationMs: number | null = null;
      let workKind: PipelineAdvanceTiming["workKind"] = "none";

      const project = await prisma.project.findUnique({ where: { id: req.params.id } });
      if (!project) {
        reply.code(404);
        return { error: "Project not found" };
      }

      const run = await prisma.pipelineRun.findFirst({
        where: { projectId: project.id, status: "running" },
        orderBy: { startedAt: "desc" },
      });
      if (!run) {
        reply.code(404);
        return { error: "No running pipeline for this project" };
      }

      const checkpointStage = inFlightStageFromCheckpoint(run.checkpoint);
      const current = (checkpointStage ?? run.currentStage) as PipelineStage;
       let checkpoint: Prisma.InputJsonValue =
         (run.checkpoint ?? {}) as Prisma.InputJsonValue;
      if (checkpointStage && checkpointStage !== (run.currentStage as PipelineStage)) {
        await prisma.pipelineEvent.create({
          data: {
            projectId: project.id,
            runId: run.id,
            stage: checkpointStage,
            level: "warn",
            message: "Resuming from checkpoint in-flight stage",
            payload: { runStage: run.currentStage, checkpointStage },
          },
        });
      }
      checkpoint = mergeInFlightCheckpoint(checkpoint, current);
      await prisma.pipelineRun.update({
        where: { id: run.id },
        data: {
          currentStage: current as PrismaPipelineStage,
          checkpoint,
        },
      });
      const budgetStage =
        current === "performance_generation" ||
        current === "media_generation" ||
        current === "audio_generation" ||
        current === "subtitle_generation" ||
        current === "assembly" ||
        current === "repair"
          ? current
          : "repair";
      const usage = await collectBudgetUsage(project.id, run.id);
      const budgetDecision = evaluateBudget(usage, getBudgetPolicy(), budgetStage);
      if (budgetDecision.hardStops.length > 0) {
        await prisma.pipelineEvent.create({
          data: {
            projectId: project.id,
            runId: run.id,
            stage: current,
            level: "warn",
            message: "Pipeline advance blocked by budget policy",
            payload: {
              budget: true,
              hardStops: budgetDecision.hardStops,
              softWarnings: budgetDecision.softWarnings,
              attemptsThisRun: usage.attemptsThisRun,
              repairCyclesThisRun: usage.repairCyclesThisRun,
              blockedScenes: budgetDecision.blockedScenes,
            },
          },
        });
        reply.code(429);
        return {
          error: "Budget hard-stop active; pipeline advance blocked",
          budget: {
            hardStops: budgetDecision.hardStops,
            softWarnings: budgetDecision.softWarnings,
          },
        };
      }

      if (current === "intake") {
        const workStarted = Date.now();
        try {
          const planningResult = await runPlanningForProject(project.id);
          workDurationMs = Date.now() - workStarted;
          workKind = "planning";
          await prisma.pipelineEvent.create({
            data: {
              projectId: project.id,
              runId: run.id,
              stage: "planning",
              level: "info",
              message: `Story planning completed (${planningResult.source})`,
              payload: {
                blueprintId: planningResult.blueprintId,
                episodeCount: planningResult.episodeCount,
                sceneCount: planningResult.sceneCount,
                source: planningResult.source,
                durationMs: workDurationMs,
              },
            },
          });
        } catch (e) {
          const msg = e instanceof Error ? e.message : "Planning failed";
          reply.code(400);
          return { error: msg };
        }
      }

      if (current === "planning") {
        const workStarted = Date.now();
        try {
          const continuityResult = await runContinuityForProject(project.id);
          workDurationMs = Date.now() - workStarted;
          workKind = "continuity";
          await prisma.pipelineEvent.create({
            data: {
              projectId: project.id,
              runId: run.id,
              stage: "continuity_setup",
              level: "info",
              message: `Continuity setup completed (${continuityResult.source})`,
              payload: {
                characterCount: continuityResult.characterCount,
                locationCount: continuityResult.locationCount,
                continuitySnapshotId: continuityResult.continuitySnapshotId,
                seriesStateId: continuityResult.seriesStateId,
                source: continuityResult.source,
                durationMs: workDurationMs,
              },
            },
          });
        } catch (e) {
          const msg = e instanceof Error ? e.message : "Continuity setup failed";
          reply.code(400);
          return { error: msg };
        }
      }

      if (current === "continuity_setup") {
        const workStarted = Date.now();
        try {
          const scriptResult = await runScriptForProject(project.id);
          workDurationMs = Date.now() - workStarted;
          workKind = "script";
          await prisma.pipelineEvent.create({
            data: {
              projectId: project.id,
              runId: run.id,
              stage: "script_generation",
              level: "info",
              message: `Script generation completed (${scriptResult.source})`,
              payload: {
                sceneCount: scriptResult.sceneCount,
                source: scriptResult.source,
                durationMs: workDurationMs,
              },
            },
          });
        } catch (e) {
          const msg = e instanceof Error ? e.message : "Script generation failed";
          reply.code(400);
          return { error: msg };
        }
      }

      if (current === "script_generation") {
        const workStarted = Date.now();
        try {
          const scenePlanResult = await runScenePlanningForProject(project.id);
          workDurationMs = Date.now() - workStarted;
          workKind = "scene_planning";
          await prisma.pipelineEvent.create({
            data: {
              projectId: project.id,
              runId: run.id,
              stage: "media_generation",
              level: "info",
              message: `Scene planning completed (${scenePlanResult.source})`,
              payload: {
                sceneCount: scenePlanResult.sceneCount,
                source: scenePlanResult.source,
                durationMs: workDurationMs,
              },
            },
          });
        } catch (e) {
          const msg = e instanceof Error ? e.message : "Scene planning failed";
          reply.code(400);
          return { error: msg };
        }
      }

      if (current === "performance_generation") {
        const workStarted = Date.now();
        try {
          if (project.outputPipeline !== "performance_video") {
            await prisma.pipelineEvent.create({
              data: {
                projectId: project.id,
                runId: run.id,
                stage: "performance_generation",
                level: "info",
                message: "Skipped performance_generation (illustrated_cinematic pipeline)",
                payload: { outputPipeline: project.outputPipeline },
              },
            });
          } else {
            const perfResult = await runPerformanceGenerationForProject(project.id, {
              runId: run.id,
            });
            if (perfResult.failures.length > 0) {
              checkpoint = mergeInFlightCheckpoint(
                checkpoint,
                current,
                perfResult.failures.map((f) => f.sceneId),
              );
              await prisma.pipelineRun.update({
                where: { id: run.id },
                data: { checkpoint },
              });
              await prisma.pipelineEvent.create({
                data: {
                  projectId: project.id,
                  runId: run.id,
                  stage: "performance_generation",
                  level: "warn",
                  message: `Performance generation partial failure (${perfResult.failures.length} scenes)`,
                  payload: {
                    sceneCount: perfResult.sceneCount,
                    assetCount: perfResult.assetCount,
                    source: perfResult.source,
                    failures: perfResult.failures,
                    durationMs: Date.now() - workStarted,
                  },
                },
              });
              reply.code(400);
              return {
                error: "Performance generation failed for some scenes",
                failures: perfResult.failures,
              };
            }
            await prisma.pipelineEvent.create({
              data: {
                projectId: project.id,
                runId: run.id,
                stage: "performance_generation",
                level: "info",
                message: `Performance generation completed (${perfResult.source})`,
                payload: {
                  sceneCount: perfResult.sceneCount,
                  assetCount: perfResult.assetCount,
                  source: perfResult.source,
                  durationMs: Date.now() - workStarted,
                },
              },
            });
          }
          workDurationMs = Date.now() - workStarted;
          workKind = "performance_generation";
        } catch (e) {
          const msg = e instanceof Error ? e.message : "Performance generation failed";
          reply.code(400);
          return { error: msg };
        }
      }

      if (current === "media_generation") {
        const workStarted = Date.now();
        try {
          const mediaResult = await runMediaGenerationForProject(project.id, { runId: run.id });
          workDurationMs = Date.now() - workStarted;
          workKind = "media_generation";
          if (mediaResult.failures.length > 0) {
            checkpoint = mergeInFlightCheckpoint(
              checkpoint,
              current,
              mediaResult.failures.map((f) => f.sceneId),
            );
            await prisma.pipelineRun.update({
              where: { id: run.id },
              data: { checkpoint },
            });
            await prisma.pipelineEvent.create({
              data: {
                projectId: project.id,
                runId: run.id,
                stage: "media_generation",
                level: "warn",
                message: `Media generation partial failure (${mediaResult.failures.length} scenes)`,
                payload: {
                  sceneCount: mediaResult.sceneCount,
                  assetCount: mediaResult.assetCount,
                  source: mediaResult.source,
                  failures: mediaResult.failures,
                  durationMs: workDurationMs,
                },
              },
            });
            reply.code(400);
            return {
              error: "Media generation failed for some scenes",
              failures: mediaResult.failures,
            };
          }
          await prisma.pipelineEvent.create({
            data: {
              projectId: project.id,
              runId: run.id,
              stage: "media_generation",
              level: "info",
              message: `Media generation completed (${mediaResult.source})`,
              payload: {
                sceneCount: mediaResult.sceneCount,
                assetCount: mediaResult.assetCount,
                source: mediaResult.source,
                durationMs: workDurationMs,
              },
            },
          });
        } catch (e) {
          const msg = e instanceof Error ? e.message : "Media generation failed";
          reply.code(400);
          return { error: msg };
        }
      }

      if (current === "audio_generation") {
        const workStarted = Date.now();
        try {
          const audioResult = await runAudioGenerationForProject(project.id, { runId: run.id });
          workDurationMs = Date.now() - workStarted;
          workKind = "audio_generation";
          if (audioResult.failures.length > 0) {
            checkpoint = mergeInFlightCheckpoint(
              checkpoint,
              current,
              audioResult.failures.map((f) => f.sceneId),
            );
            await prisma.pipelineRun.update({
              where: { id: run.id },
              data: { checkpoint },
            });
            await prisma.pipelineEvent.create({
              data: {
                projectId: project.id,
                runId: run.id,
                stage: "audio_generation",
                level: "warn",
                message: `Audio generation partial failure (${audioResult.failures.length} scenes)`,
                payload: {
                  sceneCount: audioResult.sceneCount,
                  assetCount: audioResult.assetCount,
                  source: audioResult.source,
                  failures: audioResult.failures,
                  durationMs: workDurationMs,
                },
              },
            });
            reply.code(400);
            return {
              error: "Audio generation failed for some scenes",
              failures: audioResult.failures,
            };
          }
          await prisma.pipelineEvent.create({
            data: {
              projectId: project.id,
              runId: run.id,
              stage: "audio_generation",
              level: "info",
              message: `Audio generation completed (${audioResult.source})`,
              payload: {
                sceneCount: audioResult.sceneCount,
                assetCount: audioResult.assetCount,
                source: audioResult.source,
                durationMs: workDurationMs,
              },
            },
          });
        } catch (e) {
          const msg = e instanceof Error ? e.message : "Audio generation failed";
          reply.code(400);
          return { error: msg };
        }
      }

      if (current === "subtitle_generation") {
        const workStarted = Date.now();
        try {
          const subtitleResult = await runSubtitleGenerationForProject(project.id, {
            runId: run.id,
          });
          workDurationMs = Date.now() - workStarted;
          workKind = "subtitle_generation";
          if (subtitleResult.failures.length > 0) {
            checkpoint = mergeInFlightCheckpoint(
              checkpoint,
              current,
              subtitleResult.failures.map((f) => f.sceneId),
            );
            await prisma.pipelineRun.update({
              where: { id: run.id },
              data: { checkpoint },
            });
            await prisma.pipelineEvent.create({
              data: {
                projectId: project.id,
                runId: run.id,
                stage: "subtitle_generation",
                level: "warn",
                message: `Subtitle generation partial failure (${subtitleResult.failures.length} scenes)`,
                payload: {
                  sceneCount: subtitleResult.sceneCount,
                  assetCount: subtitleResult.assetCount,
                  source: subtitleResult.source,
                  failures: subtitleResult.failures,
                  durationMs: workDurationMs,
                },
              },
            });
            reply.code(400);
            return {
              error: "Subtitle generation failed for some scenes",
              failures: subtitleResult.failures,
            };
          }
          await prisma.pipelineEvent.create({
            data: {
              projectId: project.id,
              runId: run.id,
              stage: "subtitle_generation",
              level: "info",
              message: `Subtitle generation completed (${subtitleResult.source})`,
              payload: {
                sceneCount: subtitleResult.sceneCount,
                assetCount: subtitleResult.assetCount,
                source: subtitleResult.source,
                durationMs: workDurationMs,
              },
            },
          });
        } catch (e) {
          const msg = e instanceof Error ? e.message : "Subtitle generation failed";
          reply.code(400);
          return { error: msg };
        }
      }

      if (current === "assembly") {
        const workStarted = Date.now();
        try {
          const assemblyResult = await runAssemblyForProject(project.id, {
            runId: run.id,
          });
          workDurationMs = Date.now() - workStarted;
          workKind = "assembly";
          if (assemblyResult.failures.length > 0) {
            const firstReason =
              assemblyResult.failures[0]?.reason ?? "unknown assembly failure";
            checkpoint = mergeInFlightCheckpoint(
              checkpoint,
              current,
              assemblyResult.failures.flatMap((f) => f.failedSceneIds ?? []),
            );
            await prisma.pipelineRun.update({
              where: { id: run.id },
              data: { checkpoint },
            });
            await prisma.pipelineEvent.create({
              data: {
                projectId: project.id,
                runId: run.id,
                stage: "assembly",
                level: "warn",
                message: `Assembly partial failure (${assemblyResult.failures.length} episodes): ${firstReason}`,
                payload: {
                  episodeCount: assemblyResult.episodeCount,
                  assetCount: assemblyResult.assetCount,
                  source: assemblyResult.source,
                  failures: assemblyResult.failures,
                  durationMs: workDurationMs,
                },
              },
            });
            reply.code(400);
            return {
              error: "Assembly failed for some episodes",
              failures: assemblyResult.failures,
            };
          }
          await prisma.pipelineEvent.create({
            data: {
              projectId: project.id,
              runId: run.id,
              stage: "assembly",
              level: "info",
              message: `Assembly completed (${assemblyResult.source})`,
              payload: {
                episodeCount: assemblyResult.episodeCount,
                assetCount: assemblyResult.assetCount,
                source: assemblyResult.source,
                durationMs: workDurationMs,
              },
            },
          });
        } catch (e) {
          const msg = e instanceof Error ? e.message : "Assembly failed";
          reply.code(400);
          return { error: msg };
        }
      }

      if (current === "validation") {
        const workStarted = Date.now();
        try {
          const validationResult = await runValidationForProject(project.id);
          workDurationMs = Date.now() - workStarted;
          workKind = "validation";
          const hasFailures = validationResult.failCount > 0;
          if (hasFailures) {
            checkpoint = mergeInFlightCheckpoint(checkpoint, current);
            await prisma.pipelineRun.update({
              where: { id: run.id },
              data: { checkpoint },
            });
            const repairResult = await runRepairForProject(project.id, "auto", run.id);
            await prisma.pipelineEvent.create({
              data: {
                projectId: project.id,
                runId: run.id,
                stage: "validation",
                level: "warn",
                message: `Validation failed (${validationResult.failCount} checks); auto repair triggered`,
                payload: {
                  ...validationResult,
                  repairTriggered: true,
                  repairResult,
                  durationMs: workDurationMs,
                },
              },
            });
            reply.code(400);
            return {
              error: "Validation failed; automatic repair triggered",
              validation: validationResult,
              repair: repairResult,
              timing: advanceTiming(requestStarted, workDurationMs, workKind),
            };
          }
          await prisma.pipelineEvent.create({
            data: {
              projectId: project.id,
              runId: run.id,
              stage: "validation",
              level: "info",
              message: "Validation passed",
              payload: {
                ...validationResult,
                repairTriggered: false,
                durationMs: workDurationMs,
              },
            },
          });
        } catch (e) {
          const msg = e instanceof Error ? e.message : "Validation failed";
          reply.code(400);
          return { error: msg };
        }
      }

      if (current === "repair") {
        const workStarted = Date.now();
        try {
          const repairResult = await runRepairForProject(project.id, "manual", run.id);
          workDurationMs = Date.now() - workStarted;
          workKind = "repair";
          await prisma.pipelineEvent.create({
            data: {
              projectId: project.id,
              runId: run.id,
              stage: "repair",
              level: repairResult.remainingFailures > 0 ? "warn" : "info",
              message:
                repairResult.remainingFailures > 0
                  ? "Repair completed with remaining failures"
                  : "Repair completed",
              payload: {
                trigger: "advance",
                ...repairResult,
                durationMs: workDurationMs,
              },
            },
          });
          if (repairResult.remainingFailures > 0) {
            checkpoint = mergeInFlightCheckpoint(checkpoint, current);
            await prisma.pipelineRun.update({
              where: { id: run.id },
              data: { checkpoint },
            });
            reply.code(400);
            return {
              error: "Repair did not resolve all failed validations",
              repair: repairResult,
            };
          }
        } catch (e) {
          const msg = e instanceof Error ? e.message : "Repair failed";
          reply.code(400);
          return { error: msg };
        }
      }

      const n =
        current === "validation"
          ? ("export" as PipelineStage)
          : current === "repair"
            ? ("export" as PipelineStage)
            : nextStage(current);
      if (!n) {
        const finished = await prisma.pipelineRun.update({
          where: { id: run.id },
          data: {
            status: "completed",
            completedAt: new Date(),
            checkpoint: mergeCompleteCheckpoint(checkpoint),
          },
        });
        await prisma.project.update({
          where: { id: project.id },
          data: { status: "completed" },
        });
        const timing = advanceTiming(requestStarted, workDurationMs, workKind);
        await prisma.pipelineEvent.create({
          data: {
            projectId: project.id,
            runId: run.id,
            stage: "export",
            level: "info",
            message: `Pipeline completed (stub) — ${timing.totalDurationMs}ms total`,
            payload: { durationMs: timing.totalDurationMs },
          },
        });
        return {
          run: toRunDto(finished),
          completed: true,
          timing,
        };
      }

      const updated = await prisma.pipelineRun.update({
        where: { id: run.id },
        data: {
          currentStage: n as PrismaPipelineStage,
          checkpoint: mergeAdvanceCheckpoint(checkpoint, current, n),
        },
      });

      const timing = advanceTiming(requestStarted, workDurationMs, workKind);
      await prisma.pipelineEvent.create({
        data: {
          projectId: project.id,
          runId: run.id,
          stage: n,
          level: "info",
          message: `Advanced to ${n} — ${timing.totalDurationMs}ms total`,
          payload: { from: current, to: n, durationMs: timing.totalDurationMs },
        },
      });

      return {
        run: toRunDto(updated),
        completed: false,
        timing,
      };
    },
  );

  app.get<{ Params: { id: string } }>(
    "/projects/:id/pipeline/runs",
    async (req, reply) => {
      const project = await prisma.project.findUnique({ where: { id: req.params.id } });
      if (!project) {
        reply.code(404);
        return { error: "Project not found" };
      }
      const runs = await prisma.pipelineRun.findMany({
        where: { projectId: project.id },
        orderBy: { startedAt: "desc" },
      });
      return { runs: runs.map(toRunDto) };
    },
  );

  app.get("/pipeline/stages", async () => ({
    stages: [...PIPELINE_STAGES],
  }));
}
