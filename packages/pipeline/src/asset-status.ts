export const ASSET_STATUSES = [
  "pending",
  "ready",
  "failed",
  "superseded",
] as const;

export type AssetStatus = (typeof ASSET_STATUSES)[number];
