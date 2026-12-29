import type { CreateProjectBody } from "@ai-drama/contracts";
import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { apiSend, ApiError } from "../api/client";
import { Layout } from "../components/Layout";
import { ProviderSelectionPanel } from "../components/ProviderSelectionPanel";

const defaults: CreateProjectBody = {
  title: "Untitled drama",
  sourceStory: "",
  sourceLanguage: "en",
  targetLanguage: "en",
  mode: "short",
  stylePreset: "vertical_drama_default",
  autoPartsEnabled: false,
  providerSelections: {},
};

export function ProjectNew() {
  const nav = useNavigate();
  const [form, setForm] = useState<CreateProjectBody>(defaults);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await apiSend<{ project: { id: string } }>("/projects", "POST", form);
      nav(`/projects/${res.project.id}`);
    } catch (err) {
      setError(err instanceof ApiError ? err.bodyText : "Create failed");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Layout>
      <h1>New project</h1>
      <p className="muted">Paste a storyline and choose generation settings.</p>
      {error && <div className="error-banner">{error}</div>}
      <form className="panel" onSubmit={submit}>
        <div className="grid2">
          <div>
            <label htmlFor="title">Title</label>
            <input
              id="title"
              value={form.title}
              onChange={(e) => setForm({ ...form, title: e.target.value })}
              required
            />
          </div>
          <div>
            <label htmlFor="mode">Output mode</label>
            <select
              id="mode"
              value={form.mode}
              onChange={(e) =>
                setForm({
                  ...form,
                  mode: e.target.value as CreateProjectBody["mode"],
                })
              }
            >
              <option value="short">short</option>
              <option value="episode">episode</option>
              <option value="multi_part">multi_part</option>
            </select>
          </div>
          <div>
            <label htmlFor="pipe">Visual pipeline</label>
            <select
              id="pipe"
              value={form.outputPipeline ?? "illustrated_cinematic"}
              onChange={(e) =>
                setForm({
                  ...form,
                  outputPipeline: e.target.value as CreateProjectBody["outputPipeline"],
                })
              }
            >
              <option value="illustrated_cinematic">Stills (illustrated)</option>
              <option value="performance_video">Performance video</option>
            </select>
          </div>
        </div>
        <div style={{ marginTop: "1rem" }}>
          <ProviderSelectionPanel
            value={form.providerSelections ?? {}}
            onChange={(providerSelections) => setForm({ ...form, providerSelections })}
          />
        </div>
        <div style={{ marginTop: "1rem" }}>
          <label htmlFor="story">Storyline</label>
          <textarea
            id="story"
            value={form.sourceStory}
            onChange={(e) => setForm({ ...form, sourceStory: e.target.value })}
            required
            placeholder="Raw story idea or outline…"
          />
        </div>
        <div className="grid2" style={{ marginTop: "1rem" }}>
          <div>
            <label htmlFor="srcLang">Source language</label>
            <input
              id="srcLang"
              value={form.sourceLanguage}
              onChange={(e) => setForm({ ...form, sourceLanguage: e.target.value })}
            />
          </div>
          <div>
            <label htmlFor="tgtLang">Target language</label>
            <input
              id="tgtLang"
              value={form.targetLanguage}
              onChange={(e) => setForm({ ...form, targetLanguage: e.target.value })}
            />
          </div>
        </div>
        <div className="grid2" style={{ marginTop: "1rem" }}>
          <div>
            <label htmlFor="style">Style preset</label>
            <input
              id="style"
              value={form.stylePreset}
              onChange={(e) => setForm({ ...form, stylePreset: e.target.value })}
            />
          </div>
          <div>
            <label htmlFor="dur">Target duration (sec, optional)</label>
            <input
              id="dur"
              type="number"
              min={1}
              value={form.targetDurationSec ?? ""}
              onChange={(e) =>
                setForm({
                  ...form,
                  targetDurationSec: e.target.value
                    ? Number(e.target.value)
                    : undefined,
                })
              }
            />
          </div>
        </div>
        <div className="row" style={{ marginTop: "1.25rem" }}>
          <label className="row" style={{ gap: "0.5rem", cursor: "pointer" }}>
            <input
              type="checkbox"
              checked={form.autoPartsEnabled ?? false}
              onChange={(e) =>
                setForm({ ...form, autoPartsEnabled: e.target.checked })
              }
            />
            <span className="muted">Auto-split parts (when supported)</span>
          </label>
        </div>
        <div className="row" style={{ marginTop: "1.25rem" }}>
          <button type="submit" className="primary" disabled={busy}>
            {busy ? "Creating…" : "Create project"}
          </button>
        </div>
      </form>
    </Layout>
  );
}
