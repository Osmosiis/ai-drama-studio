export type AssemblyValidationInput = {
  episodeId: string;
  sceneCount: number;
  sceneRefs: Array<{
    sceneId: string;
    stillAssetId: string | null;
    audioAssetId: string | null;
    subtitleAssetId: string | null;
  }>;
};

export type AssemblyValidationResult = {
  ok: boolean;
  checks: Record<string, unknown>;
  failureReason?: string;
};

export function validateAssemblyManifest(
  input: AssemblyValidationInput,
): AssemblyValidationResult {
  const checks: Record<string, unknown> = {};
  checks.sceneCount = input.sceneCount;
  checks.hasScenes = input.sceneRefs.length > 0;
  checks.allRefsPresent = input.sceneRefs.every(
    (s) => !!s.stillAssetId && !!s.audioAssetId && !!s.subtitleAssetId,
  );
  checks.validEpisode = !!input.episodeId;
  if (!checks.hasScenes || !checks.allRefsPresent || !checks.validEpisode) {
    return { ok: false, checks, failureReason: "Assembly prerequisites missing" };
  }
  return { ok: true, checks };
}
