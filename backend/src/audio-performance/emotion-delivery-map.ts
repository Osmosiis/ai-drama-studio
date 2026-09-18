export type DeliveryStyle = {
  pace: "slow" | "medium" | "fast";
  intensity: number; // 0–1
  pauseAfterSec: number;
};

const DEFAULT: DeliveryStyle = {
  pace: "medium",
  intensity: 0.55,
  pauseAfterSec: 0.12,
};

export function deliveryForEmotionTag(tag: string | undefined): DeliveryStyle {
  if (!tag) return DEFAULT;
  const t = tag.toLowerCase();
  if (/whisper|fear|anxious|panic/.test(t)) {
    return { pace: "slow", intensity: 0.35, pauseAfterSec: 0.22 };
  }
  if (/anger|rage|fight|confront/.test(t)) {
    return { pace: "fast", intensity: 0.9, pauseAfterSec: 0.08 };
  }
  if (/sad|grief|loss|cry/.test(t)) {
    return { pace: "slow", intensity: 0.5, pauseAfterSec: 0.2 };
  }
  if (/joy|relief|hope/.test(t)) {
    return { pace: "medium", intensity: 0.65, pauseAfterSec: 0.14 };
  }
  if (/tension|suspense|secret/.test(t)) {
    return { pace: "medium", intensity: 0.7, pauseAfterSec: 0.16 };
  }
  return DEFAULT;
}
