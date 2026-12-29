import type { ProjectProviderSelections } from "@ai-drama/contracts";
import { useEffect, useState } from "react";
import { apiGet, ApiError } from "../api/client";

type Capability = "planning" | "scenePlanning" | "image" | "video" | "narration";
type ProviderStatus = {
  id: string;
  label: string;
  configured: boolean;
  capabilities: Capability[];
  missingSecrets: string[];
  note?: string;
};

const fields: Array<{ id: Capability; label: string }> = [
  { id: "planning", label: "Story planning and scriptwriting" },
  { id: "scenePlanning", label: "Scene planning" },
  { id: "image", label: "Scene images" },
  { id: "video", label: "Moving video" },
  { id: "narration", label: "Narration" },
];

export function ProviderSelectionPanel({
  value,
  onChange,
}: {
  value: ProjectProviderSelections;
  onChange: (next: ProjectProviderSelections) => void;
}) {
  const [providers, setProviders] = useState<ProviderStatus[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [paid, setPaid] = useState<{ enabled: boolean; howToEnable: string; spendLimit: string } | null>(null);
  const missingSetup = providers
    .filter((provider) => provider.missingSecrets.length > 0)
    .map((provider) => `${provider.label}: ${provider.missingSecrets.join(", ")}`);

  useEffect(() => {
    let active = true;
    apiGet<{ providers: ProviderStatus[]; paidGeneration: NonNullable<typeof paid> }>("/providers/capabilities")
      .then((result) => {
        if (active) {
          setProviders(result.providers);
          setPaid(result.paidGeneration);
        }
      })
      .catch((err) => {
        if (active) setError(err instanceof ApiError ? err.bodyText : "Provider status is unavailable");
      });
    return () => {
      active = false;
    };
  }, []);

  return (
    <section className="panel" aria-labelledby="provider-selection-heading">
      <h2 id="provider-selection-heading">Generation providers</h2>
      <p className="muted">
        Choose a provider for each stage. Credentials stay on the server in Replit Secrets; this page only shows whether they are configured.
      </p>
      {error && <div className="error-banner">{error}</div>}
      {paid && (
        <div className={paid.enabled ? "muted" : "error-banner"} role="status">
          <strong>Paid generation is {paid.enabled ? "ENABLED" : "DISABLED"}.</strong>{" "}
          {paid.enabled ? "Provider calls can now incur charges." : paid.howToEnable} {paid.spendLimit}
        </div>
      )}
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: "1rem" }}>
        {fields.map((field) => {
          const available = providers.filter((provider) => provider.capabilities.includes(field.id));
          const selected = value[field.id] ?? "";
          return (
            <div key={field.id}>
              <label htmlFor={`provider-${field.id}`}>{field.label}</label>
              <select
                id={`provider-${field.id}`}
                value={selected}
                onChange={(event) =>
                  onChange({
                    ...value,
                    [field.id]: event.target.value || undefined,
                  })
                }
              >
                <option value="">Choose a provider</option>
                {available.map((provider) => (
                  <option key={provider.id} value={provider.id} disabled={!provider.configured}>
                    {provider.label}{provider.configured ? "" : " — not configured"}
                  </option>
                ))}
              </select>
              {selected && (() => {
                const provider = available.find((item) => item.id === selected);
                return provider?.note ? <small className="muted">{provider.note}</small> : null;
              })()}
            </div>
          );
        })}
      </div>
      {!!missingSetup.length && (
        <p className="muted" style={{ fontSize: "0.82rem", marginBottom: "0.35rem" }}>
          Missing provider credentials: {missingSetup.join(" · ")}. Add secret values in Replit Secrets.
        </p>
      )}
      <p className="muted" style={{ marginBottom: 0 }}>
        Paid performance video needs OpenAI under Scene images: it draws each scene's starting frame from your character references, using your OpenAI key. Heuristic image output is a local placeholder, not spoken audio or moving video. Narration is assembled as separate audio; no lip-sync is performed. Selected providers do not silently fall back.
      </p>
    </section>
  );
}
