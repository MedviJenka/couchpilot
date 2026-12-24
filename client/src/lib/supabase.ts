import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { runtime } from "./runtime";
import {
  DEFAULT_COMPANY_CAP,
  normalizeJob,
  type Application,
  type DataApi,
  type Dataset,
  type DecisionResult,
  type Job,
  type PipelineEvent,
  type Policy,
  type Score,
} from "./types";

/**
 * DB_MODE=remote: the dashboard reads the Supabase project directly from the browser with the publishable key and the
 * owner's own session. What a session may see is decided server-side by RLS
 * (supabase/migrations/20261208000000_couchpilot_dashboard.sql): the one owner (USER_EMAIL), read-only, plus couchpilot_decide().
 */
export interface Connection {
  url: string;
  key: string;
}

/** The project from .env (via /couchpilot.json). There is deliberately no per-browser override: one source of truth. */
export function getConnection(): Connection | null {
  const rt = runtime();
  if (rt.mode !== "remote" || !rt.supabaseUrl || !rt.supabaseKey) return null;
  if (looksSecret(rt.supabaseKey)) {
    // Defense in depth: a secret key must never be used from a browser, even if the server was misconfigured.
    console.error("Couchpilot: refusing a secret / service_role Supabase key. Put the publishable key in SUPABASE_PUBLISHABLE_KEY.");
    return null;
  }
  return { url: rt.supabaseUrl, key: rt.supabaseKey };
}

function looksSecret(key: string): boolean {
  return /^sb_secret_/.test(key.trim()) || /service_role/.test(atobSafe(key.split(".")[1] ?? ""));
}

function atobSafe(s: string): string {
  try {
    return atob(s.replace(/-/g, "+").replace(/_/g, "/"));
  } catch {
    return "";
  }
}

let cached: { id: string; client: SupabaseClient } | null = null;

export function getSupabase(): SupabaseClient | null {
  const conn = getConnection();
  if (!conn) return null;
  const id = `${conn.url}|${conn.key}`;
  if (cached?.id !== id) {
    cached = {
      id,
      client: createClient(conn.url, conn.key, {
        auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true, flowType: "pkce", storageKey: "couchpilot.auth" },
        realtime: { params: { eventsPerSecond: 10 } },
      }),
    };
  }
  return cached.client;
}

// ---- reads -----------------------------------------------------------------------------------------------------------
/** Every column except the (large) description, which the job drawer fetches on demand. */
export const JOB_COLUMNS =
  "id,url,source,ats,company,company_norm,title,title_norm,level,city,category,workplace,linkedin_id,apply_url,apply_type," +
  "role_family,prerank,state,state_reason,first_seen,last_seen,updated_at";
const SCORE_COLUMNS = "job_id,fit,role_family,cv_variant,seniority_ok,location_note,must_have_gaps,why,cover_note,scored_at";
const APP_COLUMNS = "id,job_id,status,company_norm,cv_variant,evidence,note,created_at";
const EVENT_COLUMNS = "id,ts,job_id,event,detail";
const PAGE = 1000; // PostgREST's default max-rows

type Table = "jobs" | "scores" | "applications" | "events";

async function fetchAll<T>(sb: SupabaseClient, table: Table, columns: string, orderBy: string): Promise<T[]> {
  const head = await sb.from(table).select(orderBy, { count: "exact", head: true });
  if (head.error) throw new Error(`${table}: ${head.error.message}`);
  const total = head.count ?? 0;
  const pages = Math.max(1, Math.ceil(total / PAGE));
  const results = await Promise.all(
    Array.from({ length: pages }, (_, i) =>
      sb
        .from(table)
        .select(columns)
        .order(orderBy, { ascending: true })
        .range(i * PAGE, i * PAGE + PAGE - 1),
    ),
  );
  const rows: T[] = [];
  for (const r of results) {
    if (r.error) throw new Error(`${table}: ${r.error.message}`);
    rows.push(...((r.data ?? []) as unknown as T[]));
  }
  return rows;
}

async function loadDataset(sb: SupabaseClient, eventLimit = 1500): Promise<Dataset> {
  const [jobs, scores, applications, events, policy] = await Promise.all([
    fetchAll<Job>(sb, "jobs", JOB_COLUMNS, "id"),
    fetchAll<Score>(sb, "scores", SCORE_COLUMNS, "job_id"),
    fetchAll<Application>(sb, "applications", APP_COLUMNS, "id"),
    sb
      .from("events")
      .select(EVENT_COLUMNS)
      .order("id", { ascending: false })
      .limit(eventLimit)
      .then((r) => {
        if (r.error) throw new Error(`events: ${r.error.message}`);
        return ((r.data ?? []) as unknown as PipelineEvent[]).reverse();
      }),
    loadPolicy(sb),
  ]);
  return { jobs: jobs.map(normalizeJob), scores, applications, events, policy };
}

/** couchpilot_policy() mirrors config/profile.yaml limits; databases from before that migration lack it. */
async function loadPolicy(sb: SupabaseClient): Promise<Policy> {
  const r = await sb.rpc("couchpilot_policy");
  if (r.error) {
    // PGRST202: function not in the schema cache; 42883: undefined function.
    if (r.error.code === "PGRST202" || r.error.code === "42883") return { max_apps_per_company_30d: DEFAULT_COMPANY_CAP };
    throw new Error(`policy: ${r.error.message}`);
  }
  const cap = Number((r.data as Partial<Policy> | null)?.max_apps_per_company_30d);
  return { max_apps_per_company_30d: Number.isInteger(cap) && cap >= 0 ? cap : DEFAULT_COMPANY_CAP };
}

async function loadJobsById(sb: SupabaseClient, ids: number[]): Promise<Omit<Dataset, "events" | "policy">> {
  const [jobs, scores, applications] = await Promise.all([
    sb.from("jobs").select(JOB_COLUMNS).in("id", ids),
    sb.from("scores").select(SCORE_COLUMNS).in("job_id", ids),
    sb.from("applications").select(APP_COLUMNS).in("job_id", ids),
  ]);
  for (const r of [jobs, scores, applications]) if (r.error) throw new Error(r.error.message);
  return {
    jobs: ((jobs.data ?? []) as unknown as Job[]).map(normalizeJob),
    scores: (scores.data ?? []) as unknown as Score[],
    applications: (applications.data ?? []) as unknown as Application[],
  };
}

async function loadDescription(sb: SupabaseClient, id: number): Promise<string | null> {
  const r = await sb.from("jobs").select("description").eq("id", id).maybeSingle();
  if (r.error) throw new Error(r.error.message);
  return ((r.data as { description: string | null } | null)?.description ?? null) || null;
}

// ---- writes (the one RPC) ------------------------------------------------------------------------------------------
async function decide(sb: SupabaseClient, jobId: number, decision: string): Promise<DecisionResult> {
  const r = await sb.rpc("couchpilot_decide", { p_job_id: jobId, p_decision: decision });
  if (r.error) throw new Error(r.error.message);
  return r.data as DecisionResult;
}

export function supabaseApi(sb: SupabaseClient): DataApi {
  return {
    loadDataset: (eventLimit) => loadDataset(sb, eventLimit),
    loadJobsById: (ids) => loadJobsById(sb, ids),
    loadDescription: (id) => loadDescription(sb, id),
    decide: (id, decision) => decide(sb, id, decision),
  };
}

// ---- auth + ownership ----------------------------------------------------------------------------------------------
export interface WhoAmI {
  user_id: string | null;
  email: string | null;
  /** Signed in as the owner (USER_EMAIL, set with `couchpilot db set-owner`). */
  owner: boolean;
  /** Whether any owner is set yet. */
  owner_set: boolean;
}

export type WhoAmIResult = { ok: true; who: WhoAmI } | { ok: false; reason: "missing_migration" | "error"; message: string };

export async function whoAmI(sb: SupabaseClient): Promise<WhoAmIResult> {
  const r = await sb.rpc("couchpilot_whoami");
  if (r.error) {
    // PGRST202: function not in the schema cache, i.e. the dashboard migration has not been pushed yet.
    const missing = r.error.code === "PGRST202" || /couchpilot_whoami/.test(r.error.message ?? "");
    return { ok: false, reason: missing ? "missing_migration" : "error", message: r.error.message };
  }
  return { ok: true, who: r.data as WhoAmI };
}
