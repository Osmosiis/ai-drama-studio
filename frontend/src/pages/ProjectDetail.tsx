import type {
  AssetDto,
  CharacterDto,
  EpisodeWithScenesDto,
  LocationDto,
  PipelineAdvanceTiming,
  PipelineEventDto,
  PipelineRunDto,
  ProjectDto,
  SceneActiveAssetDto,
  SeriesStateDto,
  StoryBlueprintDto,
  UpdateProjectBody,
  ValidationResultDto,
} from "@ai-drama/contracts";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { apiBaseUrl, apiGet, apiSend, ApiError } from "../api/client";
import { Layout } from "../components/Layout";
import { StageProgress } from "../components/StageProgress";
import { ProviderSelectionPanel } from "../components/ProviderSelectionPanel";
import { PaidAttemptsPanel } from "../components/PaidAttemptsPanel";

function checkpointCompleted(cp: unknown): string[] | undefined {
  if (cp && typeof cp === "object" && "completedStages" in cp) {
    const c = (cp as { completedStages?: unknown }).completedStages;
    if (Array.isArray(c) && c.every((x) => typeof x === "string")) return c as string[];
  }
  return undefined;
}

/** Avoid importing Zod schemas from contracts at runtime (dist can be stale vs source). */
function parseAdvanceTiming(raw: unknown): PipelineAdvanceTiming | null {
  if (!raw || typeof raw !== "object") return null;
  const timing = (raw as { timing?: unknown }).timing;
  if (!timing || typeof timing !== "object") return null;
  const t = timing as Record<string, unknown>;
  if (typeof t.totalDurationMs !== "number" || t.totalDurationMs < 0) return null;
  const wk = t.workKind;
  if (
    wk !== "planning" &&
    wk !== "continuity" &&
    wk !== "script" &&
    wk !== "scene_planning" &&
    wk !== "media_generation" &&
    wk !== "audio_generation" &&
    wk !== "subtitle_generation" &&
    wk !== "assembly" &&
    wk !== "validation" &&
    wk !== "repair" &&
    wk !== "none"
  ) {
    return null;
  }
  const wm = t.workDurationMs;
  return {
    workDurationMs:
      wm === null || wm === undefined
        ? null
        : typeof wm === "number" && wm >= 0
          ? wm
          : null,
    workKind: wk,
    totalDurationMs: t.totalDurationMs,
  };
}

function asObj(v: unknown): Record<string, unknown> | null {
  return v && typeof v === "object" && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : null;
}

function firstSubtitleLine(subtitlePlan: unknown): string | null {
  const sp = asObj(subtitlePlan);
  if (!sp) return null;
  const lines = sp.lines;
  if (Array.isArray(lines) && typeof lines[0] === "string") return lines[0];
  const segments = sp.segments;
  if (Array.isArray(segments)) {
    const first = asObj(segments[0]);
    if (first && typeof first.text === "string") return first.text;
  }
  return null;
}

function sceneScriptMeta(scene: EpisodeWithScenesDto["scenes"][number]) {
  const audio = asObj(scene.audioPlan);
  if (!audio) return null;
  const source =
    typeof audio.source === "string" ? audio.source : null;
  const mode = typeof audio.mode === "string" ? audio.mode : null;
  const dur =
    typeof audio.estimatedDurationSec === "number"
      ? audio.estimatedDurationSec
      : null;
  const participants = Array.isArray(audio.participants)
    ? audio.participants.filter((x): x is string => typeof x === "string")
    : [];
  const location = typeof audio.location === "string" ? audio.location : null;
  const continuityShaped =
    typeof audio.continuityShaped === "boolean"
      ? audio.continuityShaped
      : "continuity" in audio;
  const subtitle = firstSubtitleLine(scene.subtitlePlan);
  return {
    source,
    mode,
    dur,
    participants,
    location,
    continuityShaped,
    subtitle,
  };
}

function scenePlanningMeta(scene: EpisodeWithScenesDto["scenes"][number]) {
  const mp = asObj(scene.motionPlan);
  if (!mp) return null;
  return {
    shotType: typeof mp.shotType === "string" ? mp.shotType : null,
    moveType: typeof mp.cameraMove === "string" ? mp.cameraMove : null,
    transitionHint:
      typeof mp.transitionHint === "string" ? mp.transitionHint : null,
    emotionTag: typeof mp.emotionTag === "string" ? mp.emotionTag : null,
    promptVersion:
      typeof mp.promptVersion === "number" ? mp.promptVersion : null,
    fallbackVariant:
      typeof mp.fallbackVariant === "string" ? mp.fallbackVariant : null,
    continuityInjected:
      typeof mp.continuityInjected === "boolean"
        ? mp.continuityInjected
        : null,
  };
}

function sceneMediaMeta(asset: AssetDto | null) {
  if (!asset) return null;
  const m = asObj(asset.metadata);
  const source = m && typeof m.generationSource === "string" ? m.generationSource : null;
  const model = m && typeof m.generationModel === "string" ? m.generationModel : null;
  const variant = m && typeof m.usedVariant === "string" ? m.usedVariant : null;
  const attempt = m && typeof m.generationAttempt === "number" ? m.generationAttempt : null;
  const failureClass = m && typeof m.failureClass === "string" ? m.failureClass : null;
  return {
    status: asset.status,
    version: asset.version,
    uri: asset.uri,
    assetType: asset.assetType,
    source,
    model,
    variant,
    attempt,
    failureClass,
  };
}

function sceneMixedAudioValidationCheck(
  vr: ValidationResultDto[],
  sceneId: string,
): { pass: boolean; detail?: string } | null {
  let latest: ValidationResultDto | null = null;
  for (const v of vr) {
    if (v.ownerType !== "scene" || v.ownerId !== sceneId) continue;
    if (!latest || v.createdAt > latest.createdAt) latest = v;
  }
  if (!latest) return null;
  const c = latest.checks.find((ch) => ch.name === "scene_mixed_audio_asset_valid");
  if (!c) return null;
  return { pass: c.pass, detail: c.detail };
}

/** Layered mix asset (Phase 12.4+) — operator-facing diagnostics. */
function sceneMixedAudioMeta(
  asset: AssetDto | null,
  lastAssemblyHint: { reusedMix: boolean } | null | undefined,
) {
  if (!asset || asset.assetType !== "scene_mixed_audio") return null;
  const m = asObj(asset.metadata);
  const checks = m ? asObj(m.validationChecks) : null;
  const silenceRatio =
    checks && typeof checks.silenceRatio === "number" ? checks.silenceRatio : null;
  const maxVolumeDb =
    checks && typeof checks.maxVolumeDb === "number" ? checks.maxVolumeDb : null;
  const durationAligned =
    checks && typeof checks.durationAligned === "boolean" ? checks.durationAligned : null;
  const noClippingProxy =
    checks && typeof checks.noClippingProxy === "boolean" ? checks.noClippingProxy : null;
  const notMostlySilent =
    checks && typeof checks.notMostlySilent === "boolean" ? checks.notMostlySilent : null;
  const silenceIntent = m?.silenceIntent === true;
  const ck =
    m && typeof m.mixedAudioCacheKey === "string" ? m.mixedAudioCacheKey : null;
  const cacheKeyShort = ck && ck.length > 14 ? `${ck.slice(0, 12)}…` : ck;
  return {
    status: asset.status,
    version: asset.version,
    uri: asset.uri,
    lastAssemblyHint: lastAssemblyHint ?? null,
    soundtrackCueId:
      m && typeof m.soundtrackCueId === "string" ? m.soundtrackCueId : null,
    ambientCueId: m && typeof m.ambientCueId === "string" ? m.ambientCueId : null,
    soundtrackFallbackUsed: m?.soundtrackFallbackUsed === true,
    ambientFallbackUsed: m?.ambientFallbackUsed === true,
    silenceIntent,
    expectedDurationSec:
      typeof m?.expectedDurationSec === "number" ? m.expectedDurationSec : null,
    cacheKeyShort,
    durationAligned,
    silenceRatio,
    maxVolumeDb,
    clippingWarning: noClippingProxy === false,
    silenceWarning: !silenceIntent && notMostlySilent === false,
  };
}

function latestAssetByOwnerType(
  assets: AssetDto[],
  ownerType: "scene" | "episode",
  assetType: string,
) {
  const map = new Map<string, AssetDto>();
  for (const a of assets) {
    if (a.ownerType !== ownerType || a.assetType !== assetType) continue;
    const prev = map.get(a.ownerId);
    if (!prev || a.version > prev.version || (a.version === prev.version && a.createdAt > prev.createdAt)) {
      map.set(a.ownerId, a);
    }
  }
  return map;
}

type ProjectDiagnostics = {
  stageDurationTotalsMs: Record<string, number>;
  failureCountsByClass: Record<string, number>;
  repairFrequency: number;
  retryBudgetExhaustedCountByStage: Record<string, number>;
  topRetryHeavyScenes: { sceneId: string; retryScore: number }[];
  providerModelDistribution: Record<string, number>;
  cacheStats: { cacheHitCount: number; freshGenerationCount: number };
  /** Counts of structured media_generation failures (strict / no silent SVG). */
  mediaProviderFailureCountsByCode?: Record<string, number>;
  /** Core media paths: audio, subtitles, assembly (structured coreFailureCode). */
  coreMediaFailureCountsByCode?: Record<string, number>;
  /** Phase 13.1b — heuristic drift checks from validation (ffmpeg average-hash vs refs + chain). */
  visualDriftDiagnostics?: { failedChecks: number; checksObserved: number };
  performanceVideoDiagnostics?: { failedChecks: number; checksObserved: number };
  rerouteCountsByStage: Record<string, number>;
  automaticRepairSuccessRate: number | null;
  manualRepairInvocationCount: number;
  assemblyDiagnostics: {
    segmentRenderDurationTotalMs: number;
    concatPreflightFailureCount: number;
    transitionGraphFailureCount: number;
    finalOutputValidationFailureCount: number;
    segmentCacheHitRate: number | null;
    /** Reuses of persisted scene_mixed_audio during segment render (assembly). */
    mixedAudioCacheHitCount?: number;
    assemblyRetrySuccessRate: number | null;
  };
  phase12Diagnostics: {
    hookValidationFailures: number;
    syncMismatchWarnings: number;
    audioPerformanceCheckFailures: number;
    soundtrackCueDistribution: Record<string, number>;
    ambientCueDistribution: Record<string, number>;
  };
  budget: {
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
};

type BudgetSnapshot = ProjectDiagnostics["budget"];

export function ProjectDetail() {
  const { id } = useParams<{ id: string }>();
  const [project, setProject] = useState<ProjectDto | null>(null);
  const [episodes, setEpisodes] = useState<EpisodeWithScenesDto[]>([]);
  const [runs, setRuns] = useState<PipelineRunDto[]>([]);
  const [events, setEvents] = useState<PipelineEventDto[]>([]);
  const [assets, setAssets] = useState<AssetDto[]>([]);
  const [sceneActiveAssets, setSceneActiveAssets] = useState<SceneActiveAssetDto[]>([]);
  const [blueprint, setBlueprint] = useState<StoryBlueprintDto | null>(null);
  const [characters, setCharacters] = useState<CharacterDto[]>([]);
  const [locations, setLocations] = useState<LocationDto[]>([]);
  const [seriesState, setSeriesState] = useState<SeriesStateDto | null>(null);
  const [validationResults, setValidationResults] = useState<ValidationResultDto[]>(
    [],
  );
  const [diagnostics, setDiagnostics] = useState<ProjectDiagnostics | null>(null);
  const [budget, setBudget] = useState<BudgetSnapshot | null>(null);
  const [form, setForm] = useState<UpdateProjectBody>({});
  const [performanceProfileText, setPerformanceProfileText] = useState("{}");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [uploadingCharacterId, setUploadingCharacterId] = useState<string | null>(null);
  const [advanceElapsedMs, setAdvanceElapsedMs] = useState<number | null>(null);
  const [lastAdvanceTiming, setLastAdvanceTiming] =
    useState<PipelineAdvanceTiming | null>(null);

  const load = useCallback(async () => {
    if (!id) return;
    const [p, ep, r, ev, bpRes, ch, loc, ssRes, ar, sar, vr, dg, bd] = await Promise.all([
      apiGet<{ project: ProjectDto }>(`/projects/${id}`),
      apiGet<{ episodes: EpisodeWithScenesDto[] }>(`/projects/${id}/episodes`),
      apiGet<{ runs: PipelineRunDto[] }>(`/projects/${id}/pipeline/runs`),
      apiGet<{ events: PipelineEventDto[] }>(
        `/projects/${id}/pipeline/events?limit=300`,
      ),
      apiGet<{ blueprint: StoryBlueprintDto | null }>(`/projects/${id}/blueprint`),
      apiGet<{ characters: CharacterDto[] }>(`/projects/${id}/characters`),
      apiGet<{ locations: LocationDto[] }>(`/projects/${id}/locations`),
      apiGet<{ seriesState: SeriesStateDto | null }>(
        `/projects/${id}/series-state`,
      ),
      apiGet<{ assets: AssetDto[] }>(`/projects/${id}/assets`),
      apiGet<{ sceneActiveAssets: SceneActiveAssetDto[] }>(
        `/projects/${id}/scene-active-assets`,
      ),
      apiGet<{ results: ValidationResultDto[] }>(`/projects/${id}/validation-results`),
      apiGet<{ diagnostics: ProjectDiagnostics }>(`/projects/${id}/diagnostics`),
      apiGet<{ budget: BudgetSnapshot }>(`/projects/${id}/budget`),
    ]);
    setBlueprint(bpRes.blueprint);
    setCharacters(ch.characters);
    setLocations(loc.locations);
    setSeriesState(ssRes.seriesState);
    setProject(p.project);
    setForm({
      title: p.project.title,
      sourceStory: p.project.sourceStory,
      sourceLanguage: p.project.sourceLanguage,
      targetLanguage: p.project.targetLanguage,
      mode: p.project.mode,
      stylePreset: p.project.stylePreset,
      targetDurationSec: p.project.targetDurationSec,
      autoPartsEnabled: p.project.autoPartsEnabled,
      outputPipeline: p.project.outputPipeline,
      performanceProfile: p.project.performanceProfile ?? null,
      providerSelections: p.project.providerSelections ?? undefined,
    });
    setPerformanceProfileText(
      JSON.stringify(p.project.performanceProfile ?? {}, null, 2),
    );
    setEpisodes(ep.episodes);
    setRuns(r.runs);
    setEvents(ev.events);
    setAssets(ar.assets);
    setSceneActiveAssets(sar.sceneActiveAssets);
    setValidationResults(vr.results);
    setDiagnostics(dg.diagnostics);
    setBudget(bd.budget);
  }, [id]);

  useEffect(() => {
    if (!id) return;
    let cancelled = false;
    (async () => {
      try {
        await load();
      } catch (e) {
        if (!cancelled)
          setError(e instanceof ApiError ? e.bodyText : "Failed to load project");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [id, load]);

  useEffect(() => {
    if (!id || project?.status !== "running") return;
    const t = window.setInterval(() => {
      load().catch(() => {});
    }, 2500);
    return () => window.clearInterval(t);
  }, [id, project?.status, load]);

  useEffect(() => {
    if (busy !== "advance") {
      setAdvanceElapsedMs(null);
      return;
    }
    const t0 = Date.now();
    setAdvanceElapsedMs(0);
    const idTimer = window.setInterval(() => {
      setAdvanceElapsedMs(Date.now() - t0);
    }, 200);
    return () => window.clearInterval(idTimer);
  }, [busy]);

  const activeRun = useMemo(
    () => runs.find((r) => r.status === "running") ?? runs[0],
    [runs],
  );

  const hasActivePipeline = useMemo(
    () => runs.some((r) => r.status === "pending" || r.status === "running"),
    [runs],
  );
  const hasFailedValidations = useMemo(
    () => validationResults.some((r) => r.passFail === "fail" && !r.repairTriggered),
    [validationResults],
  );

  const latestSceneAsset = useMemo(() => {
    const map = new Map<string, AssetDto>();
    for (const a of assets) {
      const prev = map.get(a.ownerId);
      if (!prev) {
        map.set(a.ownerId, a);
        continue;
      }
      if (a.version > prev.version) {
        map.set(a.ownerId, a);
        continue;
      }
      if (a.version === prev.version && a.createdAt > prev.createdAt) {
        map.set(a.ownerId, a);
      }
    }
    return map;
  }, [assets]);
  const latestSceneVideoSegment = useMemo(
    () => latestAssetByOwnerType(assets, "scene", "scene_video"),
    [assets],
  );
  const latestScenePerformanceVideo = useMemo(
    () => latestAssetByOwnerType(assets, "scene", "scene_performance_video"),
    [assets],
  );
  const latestSceneMixedAudio = useMemo(
    () => latestAssetByOwnerType(assets, "scene", "scene_mixed_audio"),
    [assets],
  );

  /** Latest assembly hint per scene (events are newest-first). */
  const latestAssemblyMixedHintByScene = useMemo(() => {
    const map = new Map<string, { reusedMix: boolean }>();
    for (const ev of events) {
      if (ev.stage !== "assembly") continue;
      const p = asObj(ev.payload);
      const sceneId = p && typeof p.sceneId === "string" ? p.sceneId : null;
      if (!sceneId || map.has(sceneId)) continue;
      if (ev.message === "Scene mixed audio cache hit reused") {
        map.set(sceneId, { reusedMix: true });
        continue;
      }
      if (ev.message === "Scene segment cache hit reused") {
        map.set(sceneId, { reusedMix: true });
        continue;
      }
      if (ev.message === "Scene segment rendered") {
        map.set(sceneId, { reusedMix: p?.mixedAudioCacheHit === true });
      }
    }
    return map;
  }, [events]);
  const latestEpisodeFinalMp4 = useMemo(
    () => latestAssetByOwnerType(assets, "episode", "final_mp4"),
    [assets],
  );

  const assetsById = useMemo(() => {
    const map = new Map<string, AssetDto>();
    for (const a of assets) map.set(a.id, a);
    return map;
  }, [assets]);

  const activeAssetBySceneType = useMemo(() => {
    const map = new Map<string, AssetDto>();
    for (const p of sceneActiveAssets) {
      const a = assetsById.get(p.assetId);
      if (!a) continue;
      map.set(`${p.sceneId}:${p.assetType}`, a);
    }
    return map;
  }, [sceneActiveAssets, assetsById]);

  async function saveConfig(e: React.FormEvent) {
    e.preventDefault();
    if (!id) return;
    setBusy("save");
    setError(null);
    try {
      let perfProfile: Record<string, unknown> | null = null;
      const trimmed = performanceProfileText.trim();
      if (trimmed) {
        try {
          const parsed: unknown = JSON.parse(trimmed);
          if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
            perfProfile = parsed as Record<string, unknown>;
          } else {
            setError("Performance profile must be a JSON object");
            return;
          }
        } catch {
          setError("Performance profile JSON is invalid");
          return;
        }
      }
      await apiSend<{ project: ProjectDto }>(`/projects/${id}`, "PATCH", {
        ...form,
        performanceProfile: perfProfile,
      });
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.bodyText : "Save failed");
    } finally {
      setBusy(null);
    }
  }

  async function uploadCharacterReference(characterId: string, file?: File) {
    if (!file || !id) return;
    if (!["image/png", "image/jpeg", "image/webp"].includes(file.type)) {
      setError("Choose a PNG, JPEG, or WebP reference image.");
      return;
    }
    if (file.size > 3_800_000) {
      setError("Reference images must be 3.8 MB or smaller.");
      return;
    }
    setUploadingCharacterId(characterId);
    setError(null);
    try {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => (typeof reader.result === "string" ? resolve(reader.result) : reject(new Error("Could not read image")));
        reader.onerror = () => reject(reader.error ?? new Error("Could not read image"));
        reader.readAsDataURL(file);
      });
      const dataBase64 = dataUrl.slice(dataUrl.indexOf(",") + 1);
      await apiSend(`/projects/${id}/characters/${characterId}/references`, "POST", {
        fileName: file.name,
        mimeType: file.type,
        dataBase64,
      });
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.bodyText : "Reference image upload failed");
    } finally {
      setUploadingCharacterId(null);
    }
  }

  async function startPipeline() {
    if (!id) return;
    setBusy("start");
    setError(null);
    try {
      await apiSend(`/projects/${id}/pipeline/start`, "POST");
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.bodyText : "Start failed");
    } finally {
      setBusy(null);
    }
  }

  async function advancePipeline() {
    if (!id) return;
    setBusy("advance");
    setError(null);
    try {
      const raw = await apiSend<unknown>(`/projects/${id}/pipeline/advance`, "POST");
      setLastAdvanceTiming(parseAdvanceTiming(raw));
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.bodyText : "Advance failed");
    } finally {
      setBusy(null);
    }
  }

  async function cancelPipeline() {
    if (!id) return;
    setBusy("cancel");
    setError(null);
    try {
      await apiSend(`/projects/${id}/pipeline/cancel`, "POST");
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.bodyText : "Cancel failed");
    } finally {
      setBusy(null);
    }
  }

  async function retryFailedMediaScenes() {
    if (!id) return;
    setBusy("retry-media");
    setError(null);
    try {
      await apiSend(`/projects/${id}/pipeline/retry-media`, "POST");
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.bodyText : "Retry media failed");
    } finally {
      setBusy(null);
    }
  }

  async function retryFailedAudioScenes() {
    if (!id) return;
    setBusy("retry-audio");
    setError(null);
    try {
      await apiSend(`/projects/${id}/pipeline/retry-audio`, "POST");
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.bodyText : "Retry audio failed");
    } finally {
      setBusy(null);
    }
  }

  async function runRepair() {
    if (!id) return;
    setBusy("run-repair");
    setError(null);
    try {
      await apiSend(`/projects/${id}/pipeline/repair`, "POST");
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.bodyText : "Run repair failed");
      await load().catch(() => {});
    } finally {
      setBusy(null);
    }
  }

  if (!id) {
    return (
      <Layout>
        <p className="muted">Missing project id.</p>
      </Layout>
    );
  }

  if (!project) {
    if (!error) {
      return (
        <Layout>
          <p className="muted">Loading project…</p>
        </Layout>
      );
    }
    return (
      <Layout>
        <p className="muted">
          <Link to="/">← Projects</Link>
        </p>
        <div className="error-banner">{error}</div>
      </Layout>
    );
  }

  return (
    <Layout>
      <p className="muted">
        <Link to="/">← Projects</Link>
      </p>
      <h1>{project.title}</h1>
      <p className="row">
        <span className={`badge ${project.status}`}>{project.status}</span>
        <span className="muted">id: {project.id}</span>
      </p>
      {error && <div className="error-banner">{error}</div>}

      <PaidAttemptsPanel projectId={project.id} refreshKey={events} />

      <div className="panel">
        <h2>Settings</h2>
        <form onSubmit={saveConfig}>
          <div className="grid2">
            <div>
              <label htmlFor="title">Title</label>
              <input
                id="title"
                value={form.title ?? ""}
                onChange={(e) => setForm({ ...form, title: e.target.value })}
              />
            </div>
            <div>
              <label htmlFor="mode">Mode</label>
              <select
                id="mode"
                value={form.mode ?? "short"}
                onChange={(e) =>
                  setForm({
                    ...form,
                    mode: e.target.value as UpdateProjectBody["mode"],
                  })
                }
              >
                <option value="short">short</option>
                <option value="episode">episode</option>
                <option value="multi_part">multi_part</option>
              </select>
            </div>
            <div>
              <label htmlFor="outPipe">Output pipeline</label>
              <select
                id="outPipe"
                value={form.outputPipeline ?? "illustrated_cinematic"}
                onChange={(e) =>
                  setForm({
                    ...form,
                    outputPipeline: e.target.value as UpdateProjectBody["outputPipeline"],
                  })
                }
              >
                <option value="illustrated_cinematic">illustrated_cinematic (stills)</option>
                <option value="performance_video">performance_video (moving video)</option>
              </select>
            </div>
          </div>
          <div style={{ marginTop: "1rem" }}>
            <ProviderSelectionPanel
              value={form.providerSelections ?? {}}
              onChange={(providerSelections) => setForm({ ...form, providerSelections })}
            />
          </div>
          <div style={{ marginTop: "1rem" }}>
            <label htmlFor="perfprof">Performance profile (JSON)</label>
            <textarea
              id="perfprof"
              value={performanceProfileText}
              onChange={(e) => setPerformanceProfileText(e.target.value)}
              rows={5}
              style={{ fontFamily: "monospace", fontSize: "0.85rem" }}
              placeholder='{"speakingMode":"full_speaking","castDensity":"minimal"}'
            />
            <p className="muted" style={{ margin: "0.25rem 0 0", fontSize: "0.78rem" }}>
              Optional: speakingMode (narration_first | full_speaking), castDensity (minimal | medium |
              rich), environmentInference (automatic | guided).
            </p>
          </div>
          <div style={{ marginTop: "1rem" }}>
            <label htmlFor="story">Story</label>
            <textarea
              id="story"
              value={form.sourceStory ?? ""}
              onChange={(e) => setForm({ ...form, sourceStory: e.target.value })}
            />
          </div>
          <div className="grid2" style={{ marginTop: "1rem" }}>
            <div>
              <label htmlFor="sl">Source language</label>
              <input
                id="sl"
                value={form.sourceLanguage ?? ""}
                onChange={(e) => setForm({ ...form, sourceLanguage: e.target.value })}
              />
            </div>
            <div>
              <label htmlFor="tl">Target language</label>
              <input
                id="tl"
                value={form.targetLanguage ?? ""}
                onChange={(e) => setForm({ ...form, targetLanguage: e.target.value })}
              />
            </div>
          </div>
          <div className="grid2" style={{ marginTop: "1rem" }}>
            <div>
              <label htmlFor="style">Style</label>
              <input
                id="style"
                value={form.stylePreset ?? ""}
                onChange={(e) => setForm({ ...form, stylePreset: e.target.value })}
              />
            </div>
            <div>
              <label htmlFor="dur">Target duration (sec)</label>
              <input
                id="dur"
                type="number"
                min={1}
                value={form.targetDurationSec ?? ""}
                onChange={(e) =>
                  setForm({
                    ...form,
                    targetDurationSec: e.target.value
                      ? Number(e.target.value)
                      : null,
                  })
                }
              />
            </div>
          </div>
          <div className="row" style={{ marginTop: "1rem" }}>
            <label className="row" style={{ gap: "0.5rem" }}>
              <input
                type="checkbox"
                checked={form.autoPartsEnabled ?? false}
                onChange={(e) =>
                  setForm({ ...form, autoPartsEnabled: e.target.checked })
                }
              />
              <span className="muted">Auto parts</span>
            </label>
          </div>
          <div className="row" style={{ marginTop: "1rem" }}>
            <button type="submit" className="primary" disabled={busy === "save"}>
              {busy === "save" ? "Saving…" : "Save changes"}
            </button>
          </div>
        </form>
      </div>

      <div className="panel">
        <h2>Pipeline</h2>
        {budget && (
          <p className="row" style={{ marginTop: "0.35rem" }}>
            <span className="muted">Budget</span>
            <span className={`badge budget-${budget.budgetStatus}`}>
              {budget.budgetStatus}
            </span>
          </p>
        )}
        <p className="muted" style={{ fontSize: "0.78rem" }}>
          Legend: <span className="badge budget-healthy">healthy</span>{" "}
          <span className="badge budget-at_risk">at_risk</span>{" "}
          <span className="badge budget-constrained">constrained</span>{" "}
          <span className="badge budget-hard_stopped">hard_stopped</span>
        </p>
        <p className="muted">
          Start a run, then advance stage-by-stage. The first advance (from intake) runs story
          planning; the second (from planning) builds character / location bibles plus series
          memory; the third (from continuity_setup) generates narration/dialogue scripts, subtitle
          plans, and prompt packages for scenes; the fourth (from media_generation) creates scene
          still assets with validation + retry policy; the fifth (from audio_generation) creates
          audio mix assets with validation + retry policy; then subtitle generation and assembly
          run as real gates before validation. Events append to the log below.
        </p>
        {activeRun && (
          <>
            <p className="row">
              <span className="muted">Active run</span>
              <span className="badge">{activeRun.status}</span>
              <span className="mono muted" style={{ fontFamily: "var(--mono)", fontSize: "0.8rem" }}>
                {activeRun.id}
              </span>
            </p>
            <p className="muted" style={{ fontSize: "0.85rem" }}>
              Stage: <strong>{activeRun.currentStage}</strong>
            </p>
            {activeRun.currentStage === "intake" && (
              <p className="muted" style={{ fontSize: "0.8rem", marginTop: "0.35rem" }}>
                The next advance runs planning and moves the run to <strong>planning</strong> (that
                step creates the blueprint and episodes).
              </p>
            )}
            {activeRun.currentStage === "planning" && blueprint && (
              <p className="muted" style={{ fontSize: "0.8rem", marginTop: "0.35rem" }}>
                You are already on the next stage after intake — planning work is done. Advance
                again to run continuity setup and move to <strong>continuity_setup</strong>.
              </p>
            )}
            <StageProgress
              currentStage={activeRun.currentStage}
              checkpointCompleted={checkpointCompleted(activeRun.checkpoint)}
            />
          </>
        )}
        {!activeRun && <p className="empty">No pipeline runs yet.</p>}
        <div className="row" style={{ marginTop: "1rem", flexWrap: "wrap" }}>
          <button
            type="button"
            className="primary"
            disabled={!!busy || hasActivePipeline}
            onClick={startPipeline}
            title={
              hasActivePipeline
                ? "A pipeline run is already pending or running"
                : "Start a new pipeline run"
            }
          >
            {busy === "start" ? "Starting…" : "Start pipeline"}
          </button>
          <button
            type="button"
            disabled={!!busy || !activeRun || activeRun.status !== "running"}
            onClick={advancePipeline}
          >
            {busy === "advance" ? "Advancing…" : "Advance stage"}
          </button>
          {busy === "advance" && advanceElapsedMs !== null && (
            <span className="muted" style={{ fontSize: "0.85rem" }} aria-live="polite">
              Running… {(advanceElapsedMs / 1000).toFixed(1)}s
              {activeRun?.currentStage === "intake" &&
                " — planning (heuristic is fast; OpenAI often 10–90s)"}
              {activeRun?.currentStage === "planning" &&
                " — continuity (same idea if OpenAI is on)"}
              {activeRun?.currentStage === "continuity_setup" &&
                " — script generation (heuristic is fast; OpenAI often 10–90s)"}
              {activeRun?.currentStage === "script_generation" &&
                " — scene planning / prompt composition (heuristic is fast; OpenAI often 10–90s)"}
              {activeRun?.currentStage === "media_generation" &&
                " — media generation per scene (retry-aware; may take longer)"}
              {activeRun?.currentStage === "audio_generation" &&
                " — audio generation per scene (retry-aware; may take longer)"}
              {activeRun?.currentStage === "subtitle_generation" &&
                " — subtitle generation per scene (retry-aware; may take longer)"}
              {activeRun?.currentStage === "assembly" &&
                " — assembly by episode (creates final output manifests)"}
              {activeRun?.currentStage === "validation" &&
                " — validation pass/fail checks (may auto-trigger repair)"}
              {activeRun?.currentStage === "repair" &&
                " — targeted repair execution for failed validations"}
              {activeRun &&
                activeRun.currentStage !== "intake" &&
                activeRun.currentStage !== "planning" &&
                activeRun.currentStage !== "continuity_setup" &&
                activeRun.currentStage !== "script_generation" &&
                activeRun.currentStage !== "media_generation" &&
                activeRun.currentStage !== "audio_generation" &&
                activeRun.currentStage !== "subtitle_generation" &&
                activeRun.currentStage !== "assembly" &&
                activeRun.currentStage !== "validation" &&
                activeRun.currentStage !== "repair" &&
                " — stub stage (usually under a second)"}
            </span>
          )}
          {lastAdvanceTiming && busy !== "advance" && (
            <p className="muted" style={{ marginTop: "0.5rem", fontSize: "0.82rem" }}>
              Last advance:{" "}
              {lastAdvanceTiming.workKind !== "none" &&
              lastAdvanceTiming.workDurationMs != null ? (
                <>
                  {lastAdvanceTiming.workKind}{" "}
                  {(lastAdvanceTiming.workDurationMs / 1000).toFixed(2)}s work ·{" "}
                </>
              ) : null}
              {(lastAdvanceTiming.totalDurationMs / 1000).toFixed(2)}s total (request)
            </p>
          )}
          <button
            type="button"
            className="danger"
            disabled={!!busy || !activeRun || activeRun.status !== "running"}
            onClick={cancelPipeline}
          >
            {busy === "cancel" ? "Cancelling…" : "Cancel run"}
          </button>
          <button
            type="button"
            disabled={!!busy || !activeRun || activeRun.status !== "running"}
            onClick={retryFailedMediaScenes}
            title="Retry only scenes that failed during media generation"
          >
            {busy === "retry-media" ? "Retrying media…" : "Retry failed media scenes"}
          </button>
          <button
            type="button"
            disabled={!!busy || !activeRun || activeRun.status !== "running"}
            onClick={retryFailedAudioScenes}
            title="Retry only scenes that failed during audio generation"
          >
            {busy === "retry-audio" ? "Retrying audio…" : "Retry failed audio scenes"}
          </button>
          <button
            type="button"
            disabled={!!busy || !hasFailedValidations}
            onClick={runRepair}
            title="Run targeted repair for failed validations (does not advance stage)"
          >
            {busy === "run-repair" ? "Running repair…" : "Run Repair"}
          </button>
        </div>
        <p className="muted" style={{ marginTop: "0.75rem", fontSize: "0.82rem" }}>
          If the project is <strong>completed</strong> with no active run, use{" "}
          <strong>Start pipeline</strong> again to queue another stub run.
        </p>
      </div>

      <div className="panel">
        <h2>Story blueprint</h2>
        {!blueprint && (
          <p className="empty">
            No blueprint yet. Start the pipeline and advance past <strong>intake</strong> to
            generate one.
          </p>
        )}
        {blueprint && (
          <>
            <p className="muted" style={{ fontSize: "0.85rem" }}>
              {blueprint.totalParts} part(s) planned · id{" "}
              <span className="mono" style={{ fontFamily: "var(--mono)" }}>
                {blueprint.id}
              </span>
            </p>
            <p style={{ marginTop: "0.75rem" }}>
              <strong>Summary</strong>
            </p>
            <p className="muted">{blueprint.summary}</p>
            <p style={{ marginTop: "0.75rem" }}>
              <strong>Premise</strong>
            </p>
            <p className="muted">{blueprint.premise}</p>
            <p style={{ marginTop: "0.75rem" }}>
              <strong>Tone</strong>
            </p>
            <p className="muted">{blueprint.tone}</p>
            {blueprint.pacingProfile && (
              <details style={{ marginTop: "0.75rem" }}>
                <summary className="muted" style={{ cursor: "pointer" }}>
                  Pacing profile (JSON)
                </summary>
                <pre className="mono muted" style={{ fontSize: "0.75rem", overflow: "auto" }}>
                  {JSON.stringify(blueprint.pacingProfile, null, 2)}
                </pre>
              </details>
            )}
          </>
        )}
      </div>

      <div className="panel">
        <h2>Continuity (characters and world)</h2>
        {characters.length === 0 && locations.length === 0 && !seriesState && (
          <p className="empty">
            No continuity data yet. Advance from <strong>planning</strong> to run character/world
            extraction and series memory.
          </p>
        )}
        {characters.length > 0 && (
          <>
            <h3 style={{ fontSize: "1rem", marginBottom: "0.5rem" }}>Characters</h3>
            <ul style={{ margin: "0 0 1rem", paddingLeft: "1.25rem" }}>
              {characters.map((c) => (
                <li key={c.id} style={{ marginBottom: "0.75rem" }}>
                  <strong>{c.name}</strong>{" "}
                  <span className="muted">({c.role})</span>
                  {c.ageRange && (
                    <span className="muted"> · {c.ageRange}</span>
                  )}
                  <p className="muted" style={{ margin: "0.25rem 0 0", fontSize: "0.85rem" }}>
                    {(c.personalityTraits as { summary?: string })?.summary ??
                      "Personality traits locked for scripting."}
                  </p>
                  <div style={{ marginTop: "0.5rem" }}>
                    <label htmlFor={`character-reference-${c.id}`}>Character reference images</label>
                    <input
                      id={`character-reference-${c.id}`}
                      type="file"
                      accept="image/png,image/jpeg,image/webp"
                      disabled={uploadingCharacterId === c.id}
                      onChange={(event) => {
                        void uploadCharacterReference(c.id, event.currentTarget.files?.[0]);
                        event.currentTarget.value = "";
                      }}
                    />
                    {uploadingCharacterId === c.id && <small className="muted">Uploading…</small>}
                    {(() => {
                      const ids = Array.isArray(c.referenceAssetIds)
                        ? c.referenceAssetIds.filter((value): value is string => typeof value === "string")
                        : [];
                      const references = assets.filter((asset) => ids.includes(asset.id));
                      return references.length ? (
                        <div className="row" style={{ flexWrap: "wrap", marginTop: "0.5rem" }}>
                          {references.map((asset) => (
                            <img
                              key={asset.id}
                              src={`${apiBaseUrl()}/projects/${id}/assets/${asset.id}/file`}
                              alt={`${c.name} reference`}
                              loading="lazy"
                              style={{ width: 96, height: 96, objectFit: "cover", borderRadius: 8 }}
                            />
                          ))}
                        </div>
                      ) : (
                        <small className="muted">No reference images uploaded.</small>
                      );
                    })()}
                  </div>
                </li>
              ))}
            </ul>
          </>
        )}
        {locations.length > 0 && (
          <>
            <h3 style={{ fontSize: "1rem", marginBottom: "0.5rem" }}>Locations</h3>
            <ul style={{ margin: "0 0 1rem", paddingLeft: "1.25rem" }}>
              {locations.map((l) => (
                <li key={l.id} style={{ marginBottom: "0.75rem" }}>
                  <strong>{l.name}</strong>
                  <p className="muted" style={{ margin: "0.25rem 0 0", fontSize: "0.85rem" }}>
                    {l.description}
                  </p>
                </li>
              ))}
            </ul>
          </>
        )}
        {seriesState && (
          <details style={{ marginTop: "0.5rem" }}>
            <summary className="muted" style={{ cursor: "pointer" }}>
              Series memory (JSON)
            </summary>
            <pre className="mono muted" style={{ fontSize: "0.75rem", overflow: "auto" }}>
              {JSON.stringify(
                {
                  currentEpisode: seriesState.currentEpisode,
                  knownSecrets: seriesState.knownSecrets,
                  unresolvedConflicts: seriesState.unresolvedConflicts,
                  relationshipStates: seriesState.relationshipStates,
                  emotionalStates: seriesState.emotionalStates,
                  wardrobeStates: seriesState.wardrobeStates,
                  locationStates: seriesState.locationStates,
                },
                null,
                2,
              )}
            </pre>
          </details>
        )}
      </div>

      <div className="panel">
        <h2>Validation</h2>
        {validationResults.length === 0 && (
          <p className="empty">
            No validation results yet. Advance to <strong>validation</strong> to produce checks.
          </p>
        )}
        {validationResults.length > 0 && (
          <>
            {(() => {
              const latest = validationResults[0];
              return (
                <p className="muted" style={{ fontSize: "0.85rem" }}>
                  Latest: <strong>{latest.passFail}</strong> · score{" "}
                  <strong>{latest.score.toFixed(2)}</strong> · owner{" "}
                  <strong>
                    {latest.ownerType}:{latest.ownerId}
                  </strong>{" "}
                  · repair triggered: <strong>{latest.repairTriggered ? "yes" : "no"}</strong>
                </p>
              );
            })()}
            <div style={{ overflowX: "auto" }}>
              <table>
                <thead>
                  <tr>
                    <th>Time</th>
                    <th>Status</th>
                    <th>Owner</th>
                    <th>Score</th>
                    <th>Failure type</th>
                    <th>Failure reason</th>
                    <th>Suggested repair</th>
                    <th>Repair stage</th>
                    <th>Repair triggered</th>
                  </tr>
                </thead>
                <tbody>
                  {validationResults.slice(0, 30).map((r) => (
                    <tr key={r.id}>
                      <td className="muted">{new Date(r.createdAt).toLocaleString()}</td>
                      <td>
                        <span className={`badge ${r.passFail === "fail" ? "warn" : "completed"}`}>
                          {r.passFail}
                        </span>
                      </td>
                      <td className="mono" style={{ fontFamily: "var(--mono)", fontSize: "0.78rem" }}>
                        {r.ownerType}:{r.ownerId}
                      </td>
                      <td>{r.score.toFixed(2)}</td>
                      <td className="muted">{r.failureType ?? "—"}</td>
                      <td className="muted">{r.failureReason ?? "—"}</td>
                      <td className="muted">{r.suggestedRepair ?? "—"}</td>
                      <td className="muted">{r.repairStage ?? "—"}</td>
                      <td>{r.repairTriggered ? "yes" : "no"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </div>

      <div className="panel">
        <h2>Diagnostics</h2>
        {!diagnostics && <p className="empty">No diagnostics data yet.</p>}
        {diagnostics && (
          <>
            <p className="muted" style={{ fontSize: "0.85rem" }}>
              repair events: <strong>{diagnostics.repairFrequency}</strong> · manual repairs:{" "}
              <strong>{diagnostics.manualRepairInvocationCount}</strong> · auto-repair success:{" "}
              <strong>
                {diagnostics.automaticRepairSuccessRate == null
                  ? "—"
                  : `${(diagnostics.automaticRepairSuccessRate * 100).toFixed(0)}%`}
              </strong>
            </p>
            <div className="grid2">
              <div>
                <h3 style={{ fontSize: "0.95rem" }}>Stage durations</h3>
                <ul style={{ margin: 0, paddingLeft: "1rem" }}>
                  {Object.entries(diagnostics.stageDurationTotalsMs)
                    .sort((a, b) => b[1] - a[1])
                    .slice(0, 8)
                    .map(([stage, ms]) => (
                      <li key={stage} className="muted">
                        {stage}: {(ms / 1000).toFixed(2)}s
                      </li>
                    ))}
                </ul>
              </div>
              <div>
                <h3 style={{ fontSize: "0.95rem" }}>Failure classes</h3>
                <ul style={{ margin: 0, paddingLeft: "1rem" }}>
                  {Object.entries(diagnostics.failureCountsByClass)
                    .sort((a, b) => b[1] - a[1])
                    .map(([k, v]) => (
                      <li key={k} className="muted">
                        {k}: {v}
                      </li>
                    ))}
                </ul>
              </div>
            </div>
            <div className="grid2" style={{ marginTop: "0.75rem" }}>
              <div>
                <h3 style={{ fontSize: "0.95rem" }}>Retry hotspots</h3>
                <ul style={{ margin: 0, paddingLeft: "1rem" }}>
                  {diagnostics.topRetryHeavyScenes.slice(0, 5).map((s) => (
                    <li key={s.sceneId} className="muted" style={{ fontFamily: "var(--mono)" }}>
                      {s.sceneId}: {s.retryScore}
                    </li>
                  ))}
                </ul>
              </div>
              <div>
                <h3 style={{ fontSize: "0.95rem" }}>Provider/model usage</h3>
                <ul style={{ margin: 0, paddingLeft: "1rem" }}>
                  {Object.entries(diagnostics.providerModelDistribution)
                    .sort((a, b) => b[1] - a[1])
                    .slice(0, 8)
                    .map(([k, v]) => (
                      <li key={k} className="muted">
                        {k}: {v}
                      </li>
                    ))}
                </ul>
              </div>
            </div>
            <p className="muted" style={{ marginTop: "0.75rem", fontSize: "0.82rem" }}>
              cache hits: <strong>{diagnostics.cacheStats.cacheHitCount}</strong> · fresh
              generations: <strong>{diagnostics.cacheStats.freshGenerationCount}</strong> · reroutes:{" "}
              <strong>
                {Object.values(diagnostics.rerouteCountsByStage).reduce((a, b) => a + b, 0)}
              </strong>{" "}
              · retry budget exhausted:{" "}
              <strong>
                {Object.values(diagnostics.retryBudgetExhaustedCountByStage).reduce(
                  (a, b) => a + b,
                  0,
                )}
              </strong>
            </p>
            {diagnostics.mediaProviderFailureCountsByCode &&
              Object.keys(diagnostics.mediaProviderFailureCountsByCode).length > 0 && (
                <p className="muted" style={{ marginTop: "0.35rem", fontSize: "0.82rem" }}>
                  media provider failures (by code):{" "}
                  <strong>
                    {Object.entries(diagnostics.mediaProviderFailureCountsByCode)
                      .map(([c, n]) => `${c}=${n}`)
                      .join(", ")}
                  </strong>
                </p>
              )}
            {diagnostics.coreMediaFailureCountsByCode &&
              Object.keys(diagnostics.coreMediaFailureCountsByCode).length > 0 && (
                <p className="muted" style={{ marginTop: "0.35rem", fontSize: "0.82rem" }}>
                  core media failures (by code):{" "}
                  <strong>
                    {Object.entries(diagnostics.coreMediaFailureCountsByCode)
                      .map(([c, n]) => `${c}=${n}`)
                      .join(", ")}
                  </strong>
                </p>
              )}
            {diagnostics.visualDriftDiagnostics &&
              diagnostics.visualDriftDiagnostics.checksObserved > 0 && (
                <p className="muted" style={{ marginTop: "0.35rem", fontSize: "0.82rem" }}>
                  visual drift checks (13.1b):{" "}
                  <strong>{diagnostics.visualDriftDiagnostics.checksObserved}</strong> recorded · failed:{" "}
                  <strong>{diagnostics.visualDriftDiagnostics.failedChecks}</strong>
                </p>
              )}
            {diagnostics.performanceVideoDiagnostics &&
              diagnostics.performanceVideoDiagnostics.checksObserved > 0 && (
                <p className="muted" style={{ marginTop: "0.35rem", fontSize: "0.82rem" }}>
                  performance video checks (14):{" "}
                  <strong>{diagnostics.performanceVideoDiagnostics.checksObserved}</strong> recorded ·
                  failed: <strong>{diagnostics.performanceVideoDiagnostics.failedChecks}</strong>
                </p>
              )}
            <div
              style={{
                marginTop: "0.75rem",
                borderTop: "1px solid var(--border, #2a2a2a)",
                paddingTop: "0.6rem",
              }}
            >
              <h3 style={{ fontSize: "0.95rem" }}>Assembly diagnostics</h3>
              <p className="muted" style={{ fontSize: "0.82rem" }}>
                segment render total:{" "}
                <strong>
                  {(diagnostics.assemblyDiagnostics.segmentRenderDurationTotalMs / 1000).toFixed(2)}s
                </strong>{" "}
                · concat preflight failures:{" "}
                <strong>{diagnostics.assemblyDiagnostics.concatPreflightFailureCount}</strong> ·
                transition-graph failures:{" "}
                <strong>{diagnostics.assemblyDiagnostics.transitionGraphFailureCount}</strong> ·
                final-output validation failures:{" "}
                <strong>{diagnostics.assemblyDiagnostics.finalOutputValidationFailureCount}</strong>
              </p>
              <p className="muted" style={{ fontSize: "0.82rem" }}>
                segment cache hit rate:{" "}
                <strong>
                  {diagnostics.assemblyDiagnostics.segmentCacheHitRate == null
                    ? "—"
                    : `${(diagnostics.assemblyDiagnostics.segmentCacheHitRate * 100).toFixed(0)}%`}
                </strong>{" "}
                · assembly retry success rate:{" "}
                <strong>
                  {diagnostics.assemblyDiagnostics.assemblyRetrySuccessRate == null
                    ? "—"
                    : `${(diagnostics.assemblyDiagnostics.assemblyRetrySuccessRate * 100).toFixed(0)}%`}
                </strong>
              </p>
              <p className="muted" style={{ fontSize: "0.82rem" }}>
                mixed scene-audio reuse events:{" "}
                <strong>
                  {diagnostics.assemblyDiagnostics.mixedAudioCacheHitCount ?? "—"}
                </strong>{" "}
                <span style={{ opacity: 0.85 }}>
                  (persisted <code>scene_mixed_audio</code> hits during segment render)
                </span>
              </p>
            </div>
            <div
              style={{
                marginTop: "0.75rem",
                borderTop: "1px solid var(--border, #2a2a2a)",
                paddingTop: "0.6rem",
              }}
            >
              <h3 style={{ fontSize: "0.95rem" }}>Phase 12 (TikTok performance)</h3>
              <p className="muted" style={{ fontSize: "0.82rem" }}>
                hook validation failures:{" "}
                <strong>{diagnostics.phase12Diagnostics.hookValidationFailures}</strong> · sync
                mismatches: <strong>{diagnostics.phase12Diagnostics.syncMismatchWarnings}</strong> ·
                audio performance checks:{" "}
                <strong>{diagnostics.phase12Diagnostics.audioPerformanceCheckFailures}</strong>
              </p>
              <p className="muted" style={{ fontSize: "0.78rem" }}>
                soundtrack cues:{" "}
                {Object.entries(diagnostics.phase12Diagnostics.soundtrackCueDistribution)
                  .slice(0, 5)
                  .map(([k, v]) => `${k}:${v}`)
                  .join(", ") || "—"}{" "}
                · ambients:{" "}
                {Object.entries(diagnostics.phase12Diagnostics.ambientCueDistribution)
                  .slice(0, 5)
                  .map(([k, v]) => `${k}:${v}`)
                  .join(", ") || "—"}
              </p>
            </div>
            <div
              style={{
                marginTop: "0.75rem",
                borderTop: "1px solid var(--border, #2a2a2a)",
                paddingTop: "0.6rem",
              }}
            >
              <h3 style={{ fontSize: "0.95rem" }}>Budget</h3>
              <p className="muted" style={{ fontSize: "0.82rem" }}>
                status: <strong>{diagnostics.budget.budgetStatus}</strong>
              </p>
              <p className="muted" style={{ fontSize: "0.82rem" }}>
                attempts this run: <strong>{diagnostics.budget.attemptsThisRun}</strong> · repair
                cycles: <strong>{diagnostics.budget.repairCyclesThisRun}</strong> · estimated spend:{" "}
                <strong>${diagnostics.budget.estimatedCostUsd.toFixed(3)}</strong> · cache savings:{" "}
                <strong>${diagnostics.budget.estimatedCacheSavingsUsd.toFixed(3)}</strong>
              </p>
              <p className="muted" style={{ fontSize: "0.82rem" }}>
                soft warnings:{" "}
                <strong>
                  {diagnostics.budget.softWarnings.length
                    ? diagnostics.budget.softWarnings.join(", ")
                    : "none"}
                </strong>{" "}
                · hard stops:{" "}
                <strong>
                  {diagnostics.budget.hardStops.length
                    ? diagnostics.budget.hardStops.join(", ")
                    : "none"}
                </strong>
              </p>
              <p className="muted" style={{ fontSize: "0.82rem" }}>
                scenes blocked by budget:{" "}
                <strong>{diagnostics.budget.blockedScenesObserved.length}</strong>
              </p>
              {diagnostics.budget.blockedSceneDetails.length > 0 && (
                <details>
                  <summary className="muted" style={{ cursor: "pointer", fontSize: "0.82rem" }}>
                    Blocked scenes list
                  </summary>
                  <ul style={{ margin: "0.35rem 0 0", paddingLeft: "1rem" }}>
                    {diagnostics.budget.blockedSceneDetails.slice(0, 20).map((s) => (
                      <li key={s.sceneId} className="muted" style={{ fontFamily: "var(--mono)" }}>
                        {s.sceneId} · {s.reason}
                      </li>
                    ))}
                  </ul>
                </details>
              )}
            </div>
          </>
        )}
      </div>

      <div className="panel">
        <h2>Exports</h2>
        {(() => {
          const finals = Array.from(latestEpisodeFinalMp4.values())
            .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
          if (finals.length === 0) {
            return (
              <p className="empty">
                No final exports yet. Complete assembly and validation to generate episode MP4s.
              </p>
            );
          }
          return (
            <>
              <p className="muted" style={{ fontSize: "0.85rem" }}>
                Final outputs generated: <strong>{finals.length}</strong>
              </p>
              <table>
                <thead>
                  <tr>
                    <th>Episode</th>
                    <th>Status</th>
                    <th>Version</th>
                    <th>URI / Location</th>
                  </tr>
                </thead>
                <tbody>
                  {finals.map((a) => (
                    <tr key={a.id}>
                      <td className="mono" style={{ fontFamily: "var(--mono)", fontSize: "0.78rem" }}>
                        {a.ownerId}
                      </td>
                      <td>
                        <span className="badge">{a.status}</span>
                      </td>
                      <td>v{a.version}</td>
                      <td className="muted" style={{ fontSize: "0.82rem" }}>
                        {a.uri.startsWith("http://") || a.uri.startsWith("https://") ? (
                          <a href={a.uri} target="_blank" rel="noreferrer">
                            Open export
                          </a>
                        ) : (
                          <span className="row" style={{ gap: "0.6rem", alignItems: "center" }}>
                            <a
                              href={`${apiBaseUrl()}/projects/${id}/exports/${a.id}/download`}
                              target="_blank"
                              rel="noreferrer"
                            >
                              Download
                            </a>
                            <span className="mono" style={{ fontFamily: "var(--mono)" }}>
                              {a.uri}
                            </span>
                          </span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <p className="muted" style={{ marginTop: "0.5rem", fontSize: "0.8rem" }}>
                For local `asset:///...` URIs, files are under `ASSET_ROOT` (default
                `data/assets/...`) on the backend machine.
              </p>
            </>
          );
        })()}
      </div>

      <div className="panel">
        <h2>Runs</h2>
        {runs.length === 0 && <p className="empty">No runs recorded.</p>}
        {runs.length > 0 && (
          <table>
            <thead>
              <tr>
                <th>Status</th>
                <th>Stage</th>
                <th>Started</th>
                <th>Completed</th>
              </tr>
            </thead>
            <tbody>
              {runs.map((r) => (
                <tr key={r.id}>
                  <td>
                    <span className="badge">{r.status}</span>
                  </td>
                  <td>{r.currentStage}</td>
                  <td className="muted">{new Date(r.startedAt).toLocaleString()}</td>
                  <td className="muted">
                    {r.completedAt ? new Date(r.completedAt).toLocaleString() : "—"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      <div className="panel">
        <h2>Episodes &amp; scenes</h2>
        {episodes.length === 0 && (
          <p className="empty">
            No episodes yet. They will appear after planning phases populate the database.
          </p>
        )}
        {episodes.map((ep) => (
          <div key={ep.id} style={{ marginBottom: "1rem" }}>
            <p>
              <strong>
                Part {ep.partNumber}: {ep.title}
              </strong>{" "}
              <span className={`badge`}>{ep.status}</span>
            </p>
            {(() => {
              const finalAsset = latestEpisodeFinalMp4.get(ep.id) ?? null;
              const fm = sceneMediaMeta(finalAsset);
              if (!fm) return null;
              return (
                <p className="muted" style={{ margin: "0.2rem 0 0.35rem", fontSize: "0.82rem" }}>
                  final render: <strong>{fm.status}</strong> · v<strong>{fm.version}</strong>
                  {fm.model && (
                    <>
                      {" "}
                      · model: <strong>{fm.model}</strong>
                    </>
                  )}
                </p>
              );
            })()}
            {ep.scenes.length === 0 && (
              <p className="empty scene-nested">No scenes for this episode.</p>
            )}
            {ep.scenes.map((sc) => (
              <div key={sc.id} className="scene-nested">
                <span className="muted">Scene {sc.sceneNumber}</span>{" "}
                <span className={`badge`}>{sc.status}</span>
                {sc.sceneSummary && (
                  <p className="muted" style={{ margin: "0.25rem 0 0" }}>
                    {sc.sceneSummary}
                  </p>
                )}
                {(() => {
                  const meta = sceneScriptMeta(sc);
                  const planning = scenePlanningMeta(sc);
                  const activeStill =
                    project.outputPipeline === "performance_video"
                      ? activeAssetBySceneType.get(`${sc.id}:scene_performance_video`) ??
                        latestScenePerformanceVideo.get(sc.id) ??
                        null
                      : activeAssetBySceneType.get(`${sc.id}:scene_still`) ??
                        latestSceneAsset.get(sc.id) ??
                        null;
                  const activeAudio =
                    activeAssetBySceneType.get(`${sc.id}:audio_mix`) ?? null;
                  const activeSubtitle =
                    activeAssetBySceneType.get(`${sc.id}:subtitle_track`) ?? null;
                  const activeMixed =
                    activeAssetBySceneType.get(`${sc.id}:scene_mixed_audio`) ?? null;
                  const mixedAsset =
                    activeMixed ?? latestSceneMixedAudio.get(sc.id) ?? null;
                  const media = sceneMediaMeta(activeStill);
                  const audio = sceneMediaMeta(activeAudio);
                  const subtitle = sceneMediaMeta(activeSubtitle);
                  const segmentAsset = latestSceneVideoSegment.get(sc.id) ?? null;
                  const segment = sceneMediaMeta(segmentAsset);
                  const segMeta = segmentAsset ? asObj(segmentAsset.metadata) : null;
                  const segmentMixedAudioId =
                    segMeta && typeof segMeta.sceneMixedAudioAssetId === "string"
                      ? segMeta.sceneMixedAudioAssetId
                      : null;
                  const mixed = sceneMixedAudioMeta(
                    mixedAsset,
                    latestAssemblyMixedHintByScene.get(sc.id),
                  );
                  const mixedAudioValidation = sceneMixedAudioValidationCheck(
                    validationResults,
                    sc.id,
                  );
                  const remoteStill =
                    media?.uri.startsWith("http://") || media?.uri.startsWith("https://")
                      ? media.uri
                      : null;
                  const localStill =
                    activeStill?.uri.startsWith("asset:///") && id
                      ? `${apiBaseUrl()}/projects/${id}/assets/${activeStill.id}/file`
                      : null;
                  const stillThumbSrc = localStill ?? remoteStill;
                  const isPerfVideo = activeStill?.assetType === "scene_performance_video";
                  if (
                    !meta &&
                    !planning &&
                    !media &&
                    !audio &&
                    !subtitle &&
                    !segment &&
                    !mixed &&
                    !mixedAudioValidation
                  )
                    return null;
                  return (
                    <div
                      style={{
                        marginTop: "0.35rem",
                        borderLeft: "2px solid var(--border, #2a2a2a)",
                        paddingLeft: "0.5rem",
                      }}
                    >
                      {meta && (
                        <p className="muted" style={{ margin: 0, fontSize: "0.8rem" }}>
                          {meta.source && (
                            <>
                              source: <strong>{meta.source}</strong>{" "}
                            </>
                          )}
                          {meta.mode && (
                            <>
                              · mode: <strong>{meta.mode}</strong>{" "}
                            </>
                          )}
                          {meta.dur != null && (
                            <>
                              · est: <strong>{meta.dur}s</strong>{" "}
                            </>
                          )}
                          {meta.continuityShaped && (
                            <span className="badge" style={{ marginLeft: "0.4rem" }}>
                              continuity-shaped
                            </span>
                          )}
                        </p>
                      )}
                      {planning && (
                        <p className="muted" style={{ margin: "0.2rem 0 0", fontSize: "0.8rem" }}>
                          {planning.shotType && (
                            <>
                              shot: <strong>{planning.shotType}</strong>{" "}
                            </>
                          )}
                          {planning.moveType && (
                            <>
                              · move: <strong>{planning.moveType}</strong>{" "}
                            </>
                          )}
                          {planning.transitionHint && (
                            <>
                              · transition: <strong>{planning.transitionHint}</strong>{" "}
                            </>
                          )}
                          {planning.emotionTag && (
                            <>
                              · emotion: <strong>{planning.emotionTag}</strong>{" "}
                            </>
                          )}
                          {planning.promptVersion != null && (
                            <>
                              · v<strong>{planning.promptVersion}</strong>{" "}
                            </>
                          )}
                          {planning.fallbackVariant && (
                            <>
                              · fallback: <strong>{planning.fallbackVariant}</strong>{" "}
                            </>
                          )}
                          {planning.continuityInjected === true && (
                            <span className="badge" style={{ marginLeft: "0.4rem" }}>
                              continuity yes
                            </span>
                          )}
                          {planning.continuityInjected === false && (
                            <span className="badge" style={{ marginLeft: "0.4rem" }}>
                              continuity no
                            </span>
                          )}
                        </p>
                      )}
                      {meta?.subtitle && (
                        <p className="muted" style={{ margin: "0.2rem 0 0", fontSize: "0.8rem" }}>
                          subtitle: "{meta.subtitle}"
                        </p>
                      )}
                      {(meta && (meta.participants.length > 0 || meta.location)) && (
                        <p className="muted" style={{ margin: "0.2rem 0 0", fontSize: "0.8rem" }}>
                          {meta.participants.length > 0 && (
                            <>
                              cast: {meta.participants.join(", ")}
                              {meta.location ? " · " : ""}
                            </>
                          )}
                          {meta.location && <>location: {meta.location}</>}
                        </p>
                      )}
                      {media && (
                        <div
                          style={{
                            marginTop: "0.35rem",
                            display: "flex",
                            gap: "0.5rem",
                            alignItems: "center",
                          }}
                        >
                          {stillThumbSrc && isPerfVideo ? (
                            <video
                              src={stillThumbSrc}
                              muted
                              playsInline
                              width={46}
                              height={82}
                              style={{ objectFit: "cover", borderRadius: 4, border: "1px solid #444" }}
                            />
                          ) : stillThumbSrc ? (
                            <img
                              src={stillThumbSrc}
                              alt={`Scene ${sc.sceneNumber} still`}
                              width={46}
                              height={82}
                              style={{ objectFit: "cover", borderRadius: 4, border: "1px solid #444" }}
                            />
                          ) : (
                            <div
                              aria-label="asset-placeholder"
                              style={{
                                width: 46,
                                height: 82,
                                borderRadius: 4,
                                border: "1px solid #444",
                                display: "flex",
                                alignItems: "center",
                                justifyContent: "center",
                                fontSize: "0.68rem",
                                color: "#9aa3bd",
                              }}
                            >
                              asset
                            </div>
                          )}
                          {media.source === "heuristic" && (
                            <span className="badge" title="SVG prompt card (offline fallback)">
                              placeholder
                            </span>
                          )}
                          {media.source === "openai" && !isPerfVideo && (
                            <span className="badge" title="OpenAI Images API">
                              AI still
                            </span>
                          )}
                          {isPerfVideo && (
                            <span className="badge" title="Phase 14 performance clip">
                              performance clip
                            </span>
                          )}
                          <p className="muted" style={{ margin: 0, fontSize: "0.8rem" }}>
                            media: <strong>{media.status}</strong> · v<strong>{media.version}</strong>
                            {media.source && (
                              <>
                                {" "}
                                · src: <strong>{media.source}</strong>
                              </>
                            )}
                            {media.model && (
                              <>
                                {" "}
                                · model: <strong>{media.model}</strong>
                              </>
                            )}
                            {media.variant && (
                              <>
                                {" "}
                                · variant: <strong>{media.variant}</strong>
                              </>
                            )}
                            {media.attempt != null && (
                              <>
                                {" "}
                                · attempt: <strong>{media.attempt}</strong>
                              </>
                            )}
                            {media.failureClass && (
                              <>
                                {" "}
                                · failure: <strong>{media.failureClass}</strong>
                              </>
                            )}
                          </p>
                        </div>
                      )}
                      {audio && (
                        <p className="muted" style={{ margin: "0.2rem 0 0", fontSize: "0.8rem" }}>
                          audio: <strong>{audio.status}</strong> · v<strong>{audio.version}</strong>
                          {audio.source && (
                            <>
                              {" "}
                              · src: <strong>{audio.source}</strong>
                            </>
                          )}
                          {audio.model && (
                            <>
                              {" "}
                              · model: <strong>{audio.model}</strong>
                            </>
                          )}
                          {audio.variant && (
                            <>
                              {" "}
                              · variant: <strong>{audio.variant}</strong>
                            </>
                          )}
                          {audio.attempt != null && (
                            <>
                              {" "}
                              · attempt: <strong>{audio.attempt}</strong>
                            </>
                          )}
                          {audio.failureClass && (
                            <>
                              {" "}
                              · failure: <strong>{audio.failureClass}</strong>
                            </>
                          )}
                        </p>
                      )}
                      {mixed && (
                        <p className="muted" style={{ margin: "0.2rem 0 0", fontSize: "0.8rem" }}>
                          mixed scene audio: <strong>{mixed.status}</strong> · v
                          <strong>{mixed.version}</strong>
                          {mixed.lastAssemblyHint && (
                            <>
                              {" "}
                              · last assembly:{" "}
                              <strong>
                                {mixed.lastAssemblyHint.reusedMix
                                  ? "mix reused (cache)"
                                  : "mix rendered fresh"}
                              </strong>
                            </>
                          )}
                          {mixed.soundtrackCueId && (
                            <>
                              {" "}
                              · soundtrack cue: <strong className="mono">{mixed.soundtrackCueId}</strong>
                              {mixed.soundtrackFallbackUsed && (
                                <span className="badge" style={{ marginLeft: "0.35rem" }}>
                                  ST fallback
                                </span>
                              )}
                            </>
                          )}
                          {mixed.ambientCueId && (
                            <>
                              {" "}
                              · ambient cue: <strong className="mono">{mixed.ambientCueId}</strong>
                              {mixed.ambientFallbackUsed && (
                                <span className="badge" style={{ marginLeft: "0.35rem" }}>
                                  amb fallback
                                </span>
                              )}
                            </>
                          )}
                          {mixed.silenceIntent && (
                            <span className="badge" style={{ marginLeft: "0.35rem" }}>
                              silence intended
                            </span>
                          )}
                          {mixed.expectedDurationSec != null && (
                            <>
                              {" "}
                              · duration: <strong>{mixed.expectedDurationSec}s</strong>
                            </>
                          )}
                          {mixed.durationAligned === false && (
                            <span className="badge" style={{ marginLeft: "0.35rem" }}>
                              duration check
                            </span>
                          )}
                          {mixed.silenceRatio != null && (
                            <>
                              {" "}
                              · silence ratio: <strong>{(mixed.silenceRatio * 100).toFixed(1)}%</strong>
                            </>
                          )}
                          {mixed.maxVolumeDb != null && (
                            <>
                              {" "}
                              · peak: <strong>{mixed.maxVolumeDb.toFixed(1)} dB</strong>
                            </>
                          )}
                          {mixed.clippingWarning && (
                            <span className="badge" style={{ marginLeft: "0.35rem" }}>
                              clipping risk
                            </span>
                          )}
                          {mixed.silenceWarning && (
                            <span className="badge" style={{ marginLeft: "0.35rem" }}>
                              mostly silent
                            </span>
                          )}
                          {mixed.cacheKeyShort && (
                            <>
                              {" "}
                              · cache key: <span className="mono">{mixed.cacheKeyShort}</span>
                            </>
                          )}
                        </p>
                      )}
                      {mixedAudioValidation && (
                        <p className="muted" style={{ margin: "0.15rem 0 0", fontSize: "0.75rem" }}>
                          mixed-audio validation:{" "}
                          <strong>{mixedAudioValidation.pass ? "pass" : "fail"}</strong>
                          {mixedAudioValidation.detail && (
                            <>
                              {" "}
                              <span style={{ opacity: 0.9 }}>({mixedAudioValidation.detail})</span>
                            </>
                          )}
                        </p>
                      )}
                      {subtitle && (
                        <p className="muted" style={{ margin: "0.2rem 0 0", fontSize: "0.8rem" }}>
                          subtitles: <strong>{subtitle.status}</strong> · v<strong>{subtitle.version}</strong>
                          {subtitle.source && (
                            <>
                              {" "}
                              · src: <strong>{subtitle.source}</strong>
                            </>
                          )}
                          {subtitle.model && (
                            <>
                              {" "}
                              · model: <strong>{subtitle.model}</strong>
                            </>
                          )}
                          {subtitle.variant && (
                            <>
                              {" "}
                              · variant: <strong>{subtitle.variant}</strong>
                            </>
                          )}
                          {subtitle.attempt != null && (
                            <>
                              {" "}
                              · attempt: <strong>{subtitle.attempt}</strong>
                            </>
                          )}
                          {subtitle.failureClass && (
                            <>
                              {" "}
                              · failure: <strong>{subtitle.failureClass}</strong>
                            </>
                          )}
                        </p>
                      )}
                      {segment && (
                        <p className="muted" style={{ margin: "0.2rem 0 0", fontSize: "0.8rem" }}>
                          segment: <strong>{segment.status}</strong> · v<strong>{segment.version}</strong>
                          {segment.model && (
                            <>
                              {" "}
                              · model: <strong>{segment.model}</strong>
                            </>
                          )}
                          {segmentMixedAudioId && (
                            <>
                              {" "}
                              · mixed audio asset:{" "}
                              <span className="mono" style={{ fontSize: "0.75rem" }}>
                                {segmentMixedAudioId.slice(0, 8)}…
                              </span>
                            </>
                          )}
                          {segment.failureClass && (
                            <>
                              {" "}
                              · failure: <strong>{segment.failureClass}</strong>
                            </>
                          )}
                        </p>
                      )}
                    </div>
                  );
                })()}
              </div>
            ))}
          </div>
        ))}
      </div>

      <div className="panel">
        <h2>Event log</h2>
        <div className="log" aria-live="polite">
          {events.length === 0 && <p className="empty">No events yet.</p>}
          {events.map((ev) => {
            const payload =
              ev.payload && typeof ev.payload === "object" && ev.payload !== null
                ? (ev.payload as Record<string, unknown>)
                : null;
            const dur =
              payload && typeof payload.durationMs === "number"
                ? payload.durationMs
                : null;
            return (
              <p
                key={ev.id}
                className={`log-line ${ev.level === "warn" ? "warn" : ""} ${ev.level === "error" ? "error" : ""}`}
              >
                <span className="ts">{new Date(ev.createdAt).toISOString()}</span>{" "}
                <span className="lvl">[{ev.level}]</span>{" "}
                <span>
                  {ev.stage}: {ev.message}
                  {dur != null && (
                    <span className="muted"> ({(dur / 1000).toFixed(2)}s)</span>
                  )}
                </span>
              </p>
            );
          })}
        </div>
      </div>
    </Layout>
  );
}
