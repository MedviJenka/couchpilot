import {
  Archive,
  CircleCheckBig,
  CircleDashed,
  FileText,
  Funnel,
  Hand,
  MessageCircleQuestionMark,
  MousePointerClick,
  Sparkles,
  ThumbsUp,
  TriangleExclamationPoint,
  X,
  type LucideIcon,
} from "lucide-react";
import type { Job, JobRow, JobState } from "./types";

/** "status" tones are the reserved outcome colors; everything else is neutral or brand. */
export type Tone = "neutral" | "muted" | "brand" | "info" | "good" | "warning" | "serious" | "critical";

export interface StateMeta {
  label: string;
  short: string;
  tone: Tone;
  icon: LucideIcon;
  hint: string;
}

export const STATES: Record<JobState, StateMeta> = {
  filtered_out: { label: "Filtered out", short: "Filtered", tone: "muted", icon: Funnel, hint: "Dropped by roles.yaml / exclusions.yaml" },
  candidate: { label: "Candidate", short: "Candidate", tone: "neutral", icon: CircleDashed, hint: "Passed filters, waiting for a description" },
  described: { label: "Described", short: "Described", tone: "neutral", icon: FileText, hint: "Has a description, waiting for scoring" },
  scored: { label: "Awaiting you", short: "Scored", tone: "brand", icon: Sparkles, hint: "Scored by Claude, waiting for your approval" },
  approved: { label: "Approved", short: "Approved", tone: "info", icon: ThumbsUp, hint: "/cpilot:apply may submit it" },
  rejected: { label: "Skipped", short: "Skipped", tone: "muted", icon: X, hint: "Hidden from the digest" },
  applied: { label: "Applied", short: "Applied", tone: "good", icon: CircleCheckBig, hint: "CV sent" },
  needs_manual: { label: "Needs manual", short: "Manual", tone: "warning", icon: Hand, hint: "CAPTCHA, account or unusual form: apply by hand" },
  needs_input: { label: "Needs input", short: "Input", tone: "warning", icon: MessageCircleQuestionMark, hint: "A required question has no answer in answers.yaml" },
  easy_apply_manual: { label: "Easy Apply", short: "Easy Apply", tone: "serious", icon: MousePointerClick, hint: "LinkedIn Easy Apply is never automated: apply by hand" },
  failed: { label: "Failed", short: "Failed", tone: "critical", icon: TriangleExclamationPoint, hint: "The apply attempt failed" },
  closed: { label: "Closed", short: "Closed", tone: "muted", icon: Archive, hint: "No longer listed" },
};

export const STATE_ORDER: JobState[] = [
  "scored",
  "approved",
  "applied",
  "needs_input",
  "needs_manual",
  "easy_apply_manual",
  "failed",
  "candidate",
  "described",
  "rejected",
  "closed",
  "filtered_out",
];

export const ATTENTION_STATES: JobState[] = ["needs_input", "needs_manual", "easy_apply_manual", "failed"];

// ---- role families (config/roles.yaml). Slot = fixed categorical color: color follows the family, never its rank. --
export interface FamilyMeta {
  key: string;
  label: string;
  short: string;
  cv: string;
  slot: number;
}

export const FAMILIES: FamilyMeta[] = [
  { key: "ai_agent", label: "AI / agentic engineer", short: "AI / agents", cv: "ai", slot: 1 },
  { key: "fde_solutions", label: "Forward-deployed / solutions", short: "FDE / solutions", cv: "fde", slot: 2 },
  { key: "qa_sdet", label: "Test automation / SDET", short: "SDET / QA", cv: "sdet", slot: 3 },
  { key: "devops_platform", label: "DevOps / platform / SRE", short: "DevOps / SRE", cv: "devops", slot: 4 },
  { key: "devex_tools", label: "Developer productivity", short: "DevEx / tools", cv: "ai", slot: 5 },
  { key: "uav_aero", label: "UAV / aerospace test", short: "UAV / aero", cv: "uav", slot: 6 },
  { key: "python_backend", label: "Python backend / full-stack", short: "Python backend", cv: "ai", slot: 7 },
];

const FAMILY_BY_KEY = new Map(FAMILIES.map((f) => [f.key, f]));

// FAMILIES are the ones config/roles.example.yaml started with; any other key from the user's roles.yaml still works:
// it gets a label from its key and a color slot from a hash of the key.
const SERIES_SLOTS = 7;

function hashSlot(key: string): number {
  let h = 0;
  for (const ch of key) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return 1 + (h % SERIES_SLOTS);
}

export function familyMeta(key: string | null | undefined): FamilyMeta {
  if (key && FAMILY_BY_KEY.has(key)) return FAMILY_BY_KEY.get(key)!;
  const label = key ? key.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase()) : "Unassigned";
  return { key: key ?? "", label, short: label, cv: "", slot: key ? hashSlot(key) : 0 };
}

/** The families that occur in the data: known ones in their usual order, then custom ones from roles.yaml. */
export function familiesIn(keys: Iterable<string | null | undefined>): FamilyMeta[] {
  const present = new Set<string>();
  for (const k of keys) if (k) present.add(k);
  const known = FAMILIES.filter((f) => present.has(f.key));
  const extra = [...present].filter((k) => !FAMILY_BY_KEY.has(k)).sort().map(familyMeta);
  return [...known, ...extra];
}

export function familyColor(key: string | null | undefined): string {
  const slot = familyMeta(key).slot;
  return slot ? `var(--series-${slot})` : "var(--series-other)";
}

// ---- routes (couchpilot/digest.py `route`, couchpilot/urls.py `detect_ats`) -----------------------------------------
const ATS_PATTERNS: [string, RegExp][] = [
  ["linkedin", /(^|\.)linkedin\.com$/],
  ["comeet", /(^|\.)comeet\.(com|co)$/],
  ["lever", /(^|\.)lever\.co$/],
  ["greenhouse", /(^|\.)greenhouse\.io$/],
  ["workday", /myworkdayjobs\.com$|workday\.com$/],
  ["smartrecruiters", /smartrecruiters\.com$/],
  ["ashby", /ashbyhq\.com$/],
  ["workable", /workable\.com$/],
  ["breezy", /breezy\.hr$/],
  ["facebook", /(^|\.)(facebook\.com|fb\.com|fb\.me)$/],
];

export function host(url: string | null | undefined): string {
  if (!url) return "";
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return "";
  }
}

export function detectAts(url: string | null | undefined): string {
  const h = host(url);
  for (const [name, re] of ATS_PATTERNS) if (re.test(h)) return name;
  return h ? "other" : "unknown";
}

const ROUTE_LABELS: Record<string, string> = { comeet: "Comeet", lever: "Lever", greenhouse: "Greenhouse" };

export function route(job: Pick<Job, "apply_url" | "url" | "apply_type">): string {
  // A Facebook post with no job page (couchpilot/pipeline.py facebook_job): the user applies.
  if (job.apply_type === "manual") return job.apply_url?.startsWith("mailto:") ? "By hand · email" : "By hand · Facebook post";
  const ats = detectAts(job.apply_url || job.url);
  if (ROUTE_LABELS[ats]) return `Direct · ${ROUTE_LABELS[ats]}`;
  if (job.apply_type === "easy_apply") return "Easy Apply (manual)";
  if (job.apply_type === "external") return "LinkedIn → company site";
  if (ats === "linkedin") return "LinkedIn";
  return ats === "other" ? host(job.apply_url || job.url).replace(/^www\./, "") || "Other" : ats;
}

export function openUrl(job: Pick<Job, "apply_url" | "url">): string {
  return job.apply_url || job.url;
}

/** Only http(s) links are rendered as anchors; anything else from the DB is shown as text. */
export function safeHref(url: string | null | undefined): string | undefined {
  if (!url) return undefined;
  try {
    const u = new URL(url);
    return u.protocol === "https:" || u.protocol === "http:" ? u.toString() : undefined;
  } catch {
    return undefined;
  }
}

export function where(job: Pick<Job, "city" | "workplace">): string {
  return [job.city, job.workplace].filter(Boolean).join(" · ");
}

// ---- fit zones ---------------------------------------------------------------------------------------------------
export interface Thresholds {
  digestMin: number;
  strongMin: number;
  autoMin: number;
}

export type FitZone = "low" | "digest" | "strong" | "auto";

export function fitZone(fit: number, t: Thresholds): FitZone {
  if (fit >= t.autoMin) return "auto";
  if (fit >= t.strongMin) return "strong";
  if (fit >= t.digestMin) return "digest";
  return "low";
}

export const ZONE_LABEL: Record<FitZone, string> = {
  low: "Below digest",
  digest: "Good",
  strong: "Strong",
  auto: "Auto-apply",
};

/** Ordinal ramp: zones are ordered, so they take one hue light→dark (never categorical colors). */
export const ZONE_COLOR: Record<FitZone, string> = {
  low: "var(--seq-2)",
  digest: "var(--seq-3)",
  strong: "var(--seq-4)",
  auto: "var(--seq-5)",
};

export function fitColor(fit: number | null, t: Thresholds): string {
  if (fit === null) return "var(--ink-3)";
  return ZONE_COLOR[fitZone(fit, t)];
}

export function isOpenForDecision(row: JobRow): boolean {
  return row.state === "scored";
}

export function canApprove(row: JobRow): boolean {
  return ["scored", "rejected", "failed", "needs_input", "needs_manual"].includes(row.state) && row.score !== null;
}
export function canReject(row: JobRow): boolean {
  return ["candidate", "described", "scored", "approved", "needs_input", "needs_manual", "easy_apply_manual", "failed"].includes(row.state);
}
export function canRestore(row: JobRow): boolean {
  return (row.state === "approved" || row.state === "rejected") && row.score !== null && !row.sentAt;
}
