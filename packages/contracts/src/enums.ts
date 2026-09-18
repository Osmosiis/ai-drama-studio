import { z } from "zod";
import {
  ASSET_STATUSES,
  EPISODE_STATUSES,
  PIPELINE_RUN_STATUSES,
  PIPELINE_STAGES,
  PROJECT_STATUSES,
  SCENE_STATUSES,
} from "@ai-drama/pipeline";

function zodEnumFrom<const T extends readonly string[]>(values: T) {
  return z.enum(values as unknown as [T[number], ...T[number][]]);
}

export const ProjectStatusSchema = zodEnumFrom(PROJECT_STATUSES);
export const PipelineStageSchema = zodEnumFrom(PIPELINE_STAGES);
export const SceneStatusSchema = zodEnumFrom(SCENE_STATUSES);
export const EpisodeStatusSchema = zodEnumFrom(EPISODE_STATUSES);
export const AssetStatusSchema = zodEnumFrom(ASSET_STATUSES);
export const PipelineRunStatusSchema = zodEnumFrom(PIPELINE_RUN_STATUSES);

export const OutputModeSchema = z.enum(["short", "episode", "multi_part"]);

export const AssetOwnerTypeSchema = z.enum([
  "project",
  "episode",
  "scene",
  "character",
  "location",
]);

export const AssetTypeSchema = z.enum([
  "character_portrait",
  "location_reference",
  "scene_still",
  "scene_performance_video",
  "scene_video",
  "scene_mixed_audio",
  "audio_mix",
  "subtitle_track",
  "final_mp4",
  "other",
]);

export const OutputPipelineSchema = z.enum(["illustrated_cinematic", "performance_video"]);
