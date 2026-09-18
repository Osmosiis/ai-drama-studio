export const EPISODE_STATUSES = [
  "pending",
  "running",
  "completed",
  "failed",
] as const;

export type EpisodeStatus = (typeof EPISODE_STATUSES)[number];
