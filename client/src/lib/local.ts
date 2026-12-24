import { DEFAULT_COMPANY_CAP, normalizeJob, type DataApi, type Dataset, type DecisionResult, type PipelineEvent } from "./types";

/**
 * DB_MODE=local: the same-origin JSON API of `uv run couchpilot serve` over the local SQLite file (couchpilot/server.py).
 * No sign-in: the server listens on 127.0.0.1 only and accepts writes only from this page.
 */
export const START_HINT = "Start it with: uv run couchpilot serve";

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  let r: Response;
  try {
    r = await fetch(path, { ...init, cache: "no-store" });
  } catch {
    throw new Error(`The local Couchpilot server is not reachable. ${START_HINT}`);
  }
  if (!(r.headers.get("content-type") ?? "").includes("application/json")) {
    // e.g. the Vite dev proxy answering for a server that is not running
    throw new Error(`The local Couchpilot server is not reachable (HTTP ${r.status}). ${START_HINT}`);
  }
  const body = (await r.json()) as T & { error?: string };
  if (!r.ok) throw new Error(body.error ?? `HTTP ${r.status}`);
  return body;
}

export const localApi: DataApi = {
  async loadDataset(eventLimit = 1500) {
    const d = await api<Omit<Dataset, "policy"> & { policy?: Dataset["policy"] }>(`/api/dataset?events=${eventLimit}`);
    return { ...d, jobs: d.jobs.map(normalizeJob), policy: { max_apps_per_company_30d: d.policy?.max_apps_per_company_30d ?? DEFAULT_COMPANY_CAP } };
  },
  async loadJobsById(ids) {
    const d = await api<Omit<Dataset, "events" | "policy">>(`/api/jobs?ids=${ids.join(",")}`);
    return { ...d, jobs: d.jobs.map(normalizeJob) };
  },
  async loadDescription(id) {
    return (await api<{ description: string | null }>(`/api/jobs/${id}/description`)).description || null;
  },
  decide(id, decision) {
    return api<DecisionResult>(`/api/jobs/${id}/decision`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ decision }),
    });
  },
};

/** New pipeline events since `after`: the local stand-in for Supabase Realtime. */
export function eventsAfter(after: number): Promise<PipelineEvent[]> {
  return api<PipelineEvent[]>(`/api/events?after=${after}`);
}
