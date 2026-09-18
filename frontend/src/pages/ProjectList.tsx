import type { ProjectDto } from "@ai-drama/contracts";
import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { apiGet, ApiError } from "../api/client";
import { Layout } from "../components/Layout";

export function ProjectList() {
  const [projects, setProjects] = useState<ProjectDto[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const data = await apiGet<{ projects: ProjectDto[] }>("/projects");
        if (!cancelled) setProjects(data.projects);
      } catch (e) {
        if (!cancelled)
          setError(e instanceof ApiError ? e.bodyText : "Failed to load projects");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <Layout>
      <h1>Projects</h1>
      <p className="muted">Story-to-video pipeline orchestration (Phase 1 shell).</p>
      {error && <div className="error-banner">{error}</div>}
      <div className="panel">
        {!projects && !error && <p className="muted">Loading…</p>}
        {projects?.length === 0 && <p className="empty">No projects yet. Create one to begin.</p>}
        {projects && projects.length > 0 && (
          <table>
            <thead>
              <tr>
                <th>Title</th>
                <th>Status</th>
                <th>Mode</th>
                <th>Updated</th>
              </tr>
            </thead>
            <tbody>
              {projects.map((p) => (
                <tr key={p.id}>
                  <td>
                    <Link to={`/projects/${p.id}`}>{p.title}</Link>
                  </td>
                  <td>
                    <span className={`badge ${p.status}`}>{p.status}</span>
                  </td>
                  <td>{p.mode}</td>
                  <td className="muted">{new Date(p.updatedAt).toLocaleString()}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </Layout>
  );
}
