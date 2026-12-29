import { useCallback, useEffect, useState } from "react";
import { apiGet, apiSend, ApiError } from "../api/client";

type Item = {
  scopeId: string;
  capability: string;
  provider: string;
  used: number;
  allowed: number;
  lastStatus: string;
  lastError: string | null;
  providerJobId: string | null;
  needsApproval: boolean;
  canAbandonJob: boolean;
};

/** Shows paid request counts and is the only way to allow another request past the limit. */
export function PaidAttemptsPanel({ projectId, refreshKey }: { projectId: string; refreshKey: unknown }) {
  const [items, setItems] = useState<Item[]>([]);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setItems((await apiGet<{ items: Item[] }>(`/projects/${projectId}/paid-attempts`)).items);
    } catch (err) {
      setError(err instanceof ApiError ? err.bodyText : "Paid attempts are unavailable");
    }
  }, [projectId]);

  useEffect(() => {
    void load();
  }, [load, refreshKey]);

  async function approve(item: Item) {
    const warning =
      item.lastStatus === "failed" || item.lastStatus === "succeeded"
        ? ""
        : " The earlier request may already have been billed; check the provider account first.";
    if (!window.confirm(`Allow one more paid ${item.capability} request to ${item.provider}?${warning}`)) return;
    try {
      await apiSend(`/projects/${projectId}/paid-attempts/approve`, "POST", {
        scopeId: item.scopeId,
        capability: item.capability,
      });
      setError(null);
    } catch (err) {
      setError(err instanceof ApiError ? err.bodyText : "Approval failed");
    }
    await load();
  }

  if (!items.length && !error) return null;
  return (
    <div className="panel">
      <h2>Paid requests</h2>
      <p className="muted">
        Requests are counted across retries, repairs and resumed runs. This limits how many are sent, not what they cost.
      </p>
      {error && <div className="error-banner">{error}</div>}
      <ul>
        {items.map((item) => (
          <li key={`${item.scopeId}:${item.capability}`}>
            {item.capability} · {item.provider} · {item.used} of {item.allowed} used · last: {item.lastStatus}
            {item.providerJobId ? ` · job ${item.providerJobId}` : ""}
            {item.lastError ? <div className="muted">{item.lastError}</div> : null}
            {item.needsApproval || item.canAbandonJob ? (
              <button type="button" onClick={() => void approve(item)}>
                {item.canAbandonJob ? "Give up on this job and allow a new paid request" : "Approve one more paid request"}
              </button>
            ) : null}
          </li>
        ))}
      </ul>
    </div>
  );
}
