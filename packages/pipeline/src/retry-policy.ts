export type RetryPolicy = {
  maxAttempts: number;
  backoffMsBase: number;
  backoffMultiplier: number;
  jitterRatio: number;
};

export const DEFAULT_RETRY_POLICY: RetryPolicy = {
  maxAttempts: 3,
  backoffMsBase: 2000,
  backoffMultiplier: 2,
  jitterRatio: 0.1,
};

/**
 * Computes delay before attempt `attempt` (1-based). Pure, for worker schedulers.
 */
export function backoffDelayMs(policy: RetryPolicy, attempt: number): number {
  if (attempt < 1) return policy.backoffMsBase;
  const raw = policy.backoffMsBase * policy.backoffMultiplier ** (attempt - 1);
  const jitter = raw * policy.jitterRatio * (Math.random() * 2 - 1);
  return Math.max(0, Math.round(raw + jitter));
}
