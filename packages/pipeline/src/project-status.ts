export const PROJECT_STATUSES = [
  "draft",
  "running",
  "paused",
  "failed",
  "completed",
] as const;

export type ProjectStatus = (typeof PROJECT_STATUSES)[number];
