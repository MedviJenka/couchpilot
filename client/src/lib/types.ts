/**
 * Row shapes of the four tables, the same in Supabase (supabase/migrations/20261203000000_jobhunter_init.sql) and in the
 * local SQLite file (couchpilot/db.py). Timestamps are ISO-8601 UTC text.
 */

export type JobState =
  | "filtered_out"
  | "candidate"
  | "described"
  | "scored"
  | "approved"
  | "rejected"
  | "applied"
  | "needs_manual"
  | "needs_input"
  | "easy_apply_manual"
  | "failed"
  | "closed";

export interface Job {
  id: number;
  url: string;
  source: string;
  ats: string;
  company: string;
  company_norm: string;
  title: string;
  title_norm: string;
  level: string | null;
  city: string | null;
  category: string | null;
  workplace: string | null;
  linkedin_id: string | null;
  apply_url: string | null;
  apply_type: string | null;
  role_family: string | null;
  prerank: number;
  state: JobState;
  state_reason: string | null;
  first_seen: string;
  last_seen: string;
  updated_at: string;
}

export interface Score {
  job_id: number;
  fit: number;
  role_family: string;
  cv_variant: string;
  seniority_ok: number;
  location_note: string | null;
  /** JSON list of strings */
  must_have_gaps: string | null;
  why: string | null;
  cover_note: string | null;
  scored_at: string;
}

export interface Application {
  id: number;
  job_id: number;
  status: string;
  company_norm: string;
  cv_variant: string | null;
  evidence: string | null;
  note: string | null;
  created_at: string;
}

export interface PipelineEvent {
  id: number;
  ts: string;
  job_id: number | null;
  event: string;
  detail: string | null;
}

/** A job joined with its score and application attempts: what every view works with. */
export interface JobRow extends Job {
  score: Score | null;
  fit: number | null;
  gaps: string[];
  apps: Application[];
  /** When the CV was sent (applications.status = 'applied'), if ever. */
  sentAt: string | null;
}

/** Guardrails from config/profile.yaml that the dashboard shows (contract with couchpilot/server.py and couchpilot_policy()). */
export interface Policy {
  max_apps_per_company_30d: number;
}

/** The cap when the source does not report one (older server or database): the CLI's own ceiling. */
export const DEFAULT_COMPANY_CAP = 2;

export interface Dataset {
  jobs: Job[];
  scores: Score[];
  applications: Application[];
  events: PipelineEvent[];
  policy: Policy;
}

export type Decision = "approve" | "reject" | "restore";

export interface DecisionResult {
  id: number;
  state: JobState;
  state_reason: string;
  updated_at: string;
  previous_state: JobState;
}

/** Where the live data comes from: Supabase (DB_MODE=remote) or `couchpilot serve` (DB_MODE=local). */
export interface DataApi {
  loadDataset(eventLimit?: number): Promise<Dataset>;
  /** Re-read a handful of jobs after new events: the job rows, their scores and their application attempts. */
  loadJobsById(ids: number[]): Promise<Omit<Dataset, "events" | "policy">>;
  loadDescription(id: number): Promise<string | null>;
  decide(id: number, decision: Decision): Promise<DecisionResult>;
}

export function normalizeJob(j: Job): Job {
  return { ...j, prerank: Number(j.prerank) || 0 };
}
