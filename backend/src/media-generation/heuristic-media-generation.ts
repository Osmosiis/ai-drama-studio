import { mkdir, writeFile } from "node:fs/promises";
import { dirname, relative, resolve } from "node:path";

export type MediaGenerationInput = {
  projectId: string;
  sceneId: string;
  prompt: string;
  motionPlan: Record<string, unknown> | null;
  outputRoot: string;
  attempt: number;
  variant: "primary" | "fallback";
};

export type MediaGenerationOutput = {
  uri: string;
  width: number;
  height: number;
  format: "svg";
  bytes: number;
  generationSource: "heuristic";
  generationModel: "local-svg";
};

function escapeXml(v: string) {
  return v
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export async function generateHeuristicSceneStill(
  input: MediaGenerationInput,
): Promise<MediaGenerationOutput> {
  const width = 1080;
  const height = 1920;
  const dir = resolve(input.outputRoot, input.projectId, "scene-stills");
  await mkdir(dir, { recursive: true });

  const shot =
    input.motionPlan && typeof input.motionPlan.shotType === "string"
      ? input.motionPlan.shotType
      : "medium";
  const move =
    input.motionPlan && typeof input.motionPlan.cameraMove === "string"
      ? input.motionPlan.cameraMove
      : "hold";
  const mood =
    input.motionPlan && typeof input.motionPlan.emotionTag === "string"
      ? input.motionPlan.emotionTag
      : "dramatic";

  const safePrompt = escapeXml(input.prompt.slice(0, 260));
  const name = `${input.sceneId}-a${input.attempt}-${input.variant}.svg`;
  const abs = resolve(dir, name);
  const rel = relative(resolve(input.outputRoot), abs).replace(/\\/g, "/");
  const uri = `asset:///${rel}`;

  const svg = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#151a2d"/>
      <stop offset="100%" stop-color="#2f1d24"/>
    </linearGradient>
  </defs>
  <rect width="${width}" height="${height}" fill="url(#bg)"/>
  <rect x="80" y="120" width="${width - 160}" height="${height - 240}" fill="none" stroke="#b8bfd7" stroke-opacity="0.35" stroke-width="2"/>
  <text x="90" y="190" font-size="36" fill="#f6f7fb" font-family="Inter,Segoe UI,Arial">AI Drama Scene Still</text>
  <text x="90" y="245" font-size="24" fill="#d4d9ec" font-family="Inter,Segoe UI,Arial">shot=${escapeXml(shot)} · move=${escapeXml(move)} · mood=${escapeXml(mood)}</text>
  <foreignObject x="90" y="300" width="${width - 180}" height="${height - 380}">
    <div xmlns="http://www.w3.org/1999/xhtml" style="color:#e8ebf8;font-family:Inter,Segoe UI,Arial;font-size:26px;line-height:1.35;white-space:pre-wrap;">
${safePrompt}
    </div>
  </foreignObject>
</svg>`;

  await writeFile(abs, svg, "utf8");
  const bytes = Buffer.byteLength(svg, "utf8");

  return {
    uri,
    width,
    height,
    format: "svg",
    bytes,
    generationSource: "heuristic",
    generationModel: "local-svg",
  };
}
