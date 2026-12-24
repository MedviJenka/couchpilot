import { dayKey, isoDayKey, lastDays, parseGaps, startOfDay, toDate } from "./format";
import { ATTENTION_STATES, FAMILIES, fitZone, type FitZone, type Thresholds } from "./meta";
import type { Application, Dataset, JobRow, PipelineEvent, Score } from "./types";

const DAY = 86_400_000;

export function buildRows(ds: Dataset): JobRow[] {
  const scoreBy = new Map<number, Score>(ds.scores.map((s) => [s.job_id, s]));
  const appsBy = new Map<number, Application[]>();
  for (const a of ds.applications) {
    const list = appsBy.get(a.job_id);
    if (list) list.push(a);
    else appsBy.set(a.job_id, [a]);
  }
  return ds.jobs.map((j) => {
    const score = scoreBy.get(j.id) ?? null;
    const apps = (appsBy.get(j.id) ?? []).sort((a, b) => a.created_at.localeCompare(b.created_at));
    const sent = apps.find((a) => a.status === "applied");
    return {
      ...j,
      score,
      fit: score ? score.fit : null,
      gaps: parseGaps(score?.must_have_gaps),
      apps,
      sentAt: sent ? sent.created_at : null,
    };
  });
}

export type Period = 7 | 30 | 90 | 0; // 0 = all time

export function sinceMs(period: Period): number {
  return period === 0 ? 0 : startOfDay().getTime() - (period - 1) * DAY;
}

export function inPeriod(iso: string | null | undefined, period: Period): boolean {
  if (period === 0) return true;
  const d = toDate(iso);
  return !!d && d.getTime() >= sinceMs(period);
}

// ---- funnel ----------------------------------------------------------------------------------------------------------
export interface FunnelStage {
  key: string;
  label: string;
  hint: string;
  count: number;
}

/** Highest stage a job reached, from its state plus whether it has a score / an apply attempt. */
function stageOf(r: JobRow): number {
  if (r.sentAt || r.state === "applied") return 5;
  if (r.apps.length || ["approved", "needs_manual", "needs_input", "easy_apply_manual", "failed"].includes(r.state)) return 4;
  if (r.score) return 3;
  if (r.state === "described") return 2;
  if (r.state === "filtered_out") return 0;
  return 1;
}

export function funnel(rows: JobRow[], period: Period): FunnelStage[] {
  const counts = [0, 0, 0, 0, 0, 0];
  for (const r of rows) {
    if (!inPeriod(r.first_seen, period)) continue;
    const s = stageOf(r);
    for (let i = 0; i <= s; i++) counts[i]++;
  }
  return [
    { key: "discovered", label: "Discovered", hint: "Every posting seen in the period", count: counts[0] },
    { key: "passed", label: "Passed filters", hint: "Kept by roles.yaml + exclusions.yaml", count: counts[1] },
    { key: "described", label: "Described", hint: "Description fetched", count: counts[2] },
    { key: "scored", label: "Scored", hint: "Claude scored the fit", count: counts[3] },
    { key: "approved", label: "Approved", hint: "By you or auto-approve (fit ≥ auto)", count: counts[4] },
    { key: "applied", label: "Applied", hint: "CV sent", count: counts[5] },
  ];
}

// ---- time series -----------------------------------------------------------------------------------------------------
export interface DayPoint {
  key: string;
  date: Date;
  discovered: number;
  passed: number;
  scored: number;
  applied: number;
}

export function daily(rows: JobRow[], days: number): DayPoint[] {
  const span = lastDays(days);
  const idx = new Map(span.map((d, i) => [dayKey(d), i]));
  const pts: DayPoint[] = span.map((d) => ({ key: dayKey(d), date: d, discovered: 0, passed: 0, scored: 0, applied: 0 }));
  for (const r of rows) {
    const di = idx.get(isoDayKey(r.first_seen) ?? "");
    if (di !== undefined) {
      pts[di].discovered++;
      if (r.state !== "filtered_out") pts[di].passed++;
    }
    if (r.score) {
      const si = idx.get(isoDayKey(r.score.scored_at) ?? "");
      if (si !== undefined) pts[si].scored++;
    }
    if (r.sentAt) {
      const ai = idx.get(isoDayKey(r.sentAt) ?? "");
      if (ai !== undefined) pts[ai].applied++;
    }
  }
  return pts;
}

// ---- fit histogram ---------------------------------------------------------------------------------------------------
export interface FitBin {
  from: number;
  to: number;
  label: string;
  count: number;
  zone: FitZone;
}

export function fitHistogram(rows: JobRow[], t: Thresholds, period: Period, bin = 5): FitBin[] {
  const bins: FitBin[] = [];
  for (let f = 0; f < 100; f += bin) {
    const to = Math.min(100, f + bin - 1 + (f + bin >= 100 ? 1 : 0));
    bins.push({ from: f, to, label: `${f}`, count: 0, zone: fitZone(f, t) });
  }
  for (const r of rows) {
    if (r.fit === null || !inPeriod(r.score?.scored_at, period)) continue;
    const i = Math.min(bins.length - 1, Math.floor(r.fit / bin));
    bins[i].count++;
  }
  // Start the axis at the first non-empty bin (fits under ~20 are rare) but never above 40.
  const first = bins.findIndex((b) => b.count > 0);
  const start = first < 0 ? 8 : Math.min(first, 8);
  return bins.slice(start);
}

// ---- families --------------------------------------------------------------------------------------------------------
export interface FamilyStat {
  key: string;
  active: number;
  scored: number;
  strong: number;
  applied: number;
  avgFit: number | null;
}

export function familyStats(rows: JobRow[], t: Thresholds, period: Period): FamilyStat[] {
  const map = new Map<string, { active: number; scored: number; strong: number; applied: number; fitSum: number }>();
  for (const r of rows) {
    if (!inPeriod(r.first_seen, period)) continue;
    if (r.state === "filtered_out") continue;
    const key = r.score?.role_family ?? r.role_family ?? "";
    if (!key) continue;
    const m = map.get(key) ?? { active: 0, scored: 0, strong: 0, applied: 0, fitSum: 0 };
    if (r.state !== "closed" && r.state !== "rejected") m.active++;
    if (r.fit !== null) {
      m.scored++;
      m.fitSum += r.fit;
      if (r.fit >= t.strongMin) m.strong++;
    }
    if (r.sentAt) m.applied++;
    map.set(key, m);
  }
  const known = FAMILIES.map((f) => f.key);
  const keys = [...known.filter((k) => map.has(k)), ...[...map.keys()].filter((k) => !known.includes(k))];
  return keys
    .map((key) => {
      const m = map.get(key)!;
      return { key, active: m.active, scored: m.scored, strong: m.strong, applied: m.applied, avgFit: m.scored ? m.fitSum / m.scored : null };
    })
    .sort((a, b) => b.scored - a.scored || b.active - a.active);
}

// ---- companies -------------------------------------------------------------------------------------------------------
export interface CompanyStat {
  company: string;
  norm: string;
  matches: number;
  strong: number;
  best: number;
  applied30: number;
  approved: number;
  jobs: JobRow[];
}

export function companyStats(rows: JobRow[], t: Thresholds, period: Period): CompanyStat[] {
  const since30 = Date.now() - 30 * DAY;
  const map = new Map<string, CompanyStat>();
  for (const r of rows) {
    if (r.fit === null) continue;
    const inP = inPeriod(r.first_seen, period);
    let c = map.get(r.company_norm);
    if (!c) {
      c = { company: r.company, norm: r.company_norm, matches: 0, strong: 0, best: 0, applied30: 0, approved: 0, jobs: [] };
      map.set(r.company_norm, c);
    }
    if (r.sentAt && (toDate(r.sentAt)?.getTime() ?? 0) >= since30) c.applied30++;
    if (r.state === "approved") c.approved++;
    if (!inP || r.fit < t.digestMin) continue;
    c.matches++;
    if (r.fit >= t.strongMin) c.strong++;
    c.best = Math.max(c.best, r.fit);
    c.jobs.push(r);
  }
  return [...map.values()].filter((c) => c.matches > 0).sort((a, b) => b.matches - a.matches || b.best - a.best);
}

/** Per-company use of the "N applications per 30 days" cap, for companies with a CV sent in the last 30 days. */
export interface CapRow {
  company: string;
  norm: string;
  used: number;
  approved: number;
  sent: { at: string; title: string; id: number }[];
  freesOn: Date | null;
}

export function companyCaps(rows: JobRow[], cap: number): CapRow[] {
  const since = Date.now() - 30 * DAY;
  const map = new Map<string, CapRow>();
  for (const r of rows) {
    const sentT = r.sentAt ? toDate(r.sentAt)!.getTime() : 0;
    const recent = sentT >= since;
    if (!recent && r.state !== "approved") continue;
    const c = map.get(r.company_norm) ?? { company: r.company, norm: r.company_norm, used: 0, approved: 0, sent: [], freesOn: null };
    if (recent) {
      c.used++;
      c.sent.push({ at: r.sentAt!, title: r.title, id: r.id });
    }
    if (r.state === "approved") c.approved++;
    map.set(r.company_norm, c);
  }
  for (const c of map.values()) {
    c.sent.sort((a, b) => a.at.localeCompare(b.at));
    c.freesOn = c.used + c.approved >= cap && c.sent.length ? new Date(toDate(c.sent[0].at)!.getTime() + 30 * DAY) : null;
  }
  return [...map.values()].sort((a, b) => b.used + b.approved - (a.used + a.approved) || a.company.localeCompare(b.company));
}

// ---- heatmap ---------------------------------------------------------------------------------------------------------
export type HeatMetric = "applied" | "scored" | "discovered";

export interface HeatCell {
  key: string;
  date: Date;
  count: number;
  future: boolean;
}

/** `weeks` columns of Monday-first weeks ending this week. */
export function heatmap(rows: JobRow[], metric: HeatMetric, weeks = 18): HeatCell[][] {
  const counts = new Map<string, number>();
  const bump = (iso: string | null | undefined) => {
    const k = isoDayKey(iso);
    if (k) counts.set(k, (counts.get(k) ?? 0) + 1);
  };
  for (const r of rows) {
    if (metric === "applied") bump(r.sentAt);
    else if (metric === "scored") bump(r.score?.scored_at);
    else bump(r.first_seen);
  }
  const today = startOfDay();
  const dow = (today.getDay() + 6) % 7; // Monday = 0
  const start = new Date(today.getTime() - (dow + (weeks - 1) * 7) * DAY);
  const cols: HeatCell[][] = [];
  for (let w = 0; w < weeks; w++) {
    const col: HeatCell[] = [];
    for (let d = 0; d < 7; d++) {
      const date = new Date(start.getTime() + (w * 7 + d) * DAY);
      const key = dayKey(date);
      col.push({ key, date, count: counts.get(key) ?? 0, future: date.getTime() > today.getTime() });
    }
    cols.push(col);
  }
  return cols;
}

// ---- KPIs ------------------------------------------------------------------------------------------------------------
export interface Kpis {
  awaiting: number;
  awaitingStrong: number;
  sent7: number;
  sent30: number;
  sentPrev7: number;
  avgFit: number | null;
  avgFitPrev: number | null;
  attention: number;
  approvedQueue: number;
  autoToday: number;
  discoveredToday: number;
  sparkSent: number[];
  sparkScored: number[];
  sparkDiscovered: number[];
}

export function kpis(rows: JobRow[], events: PipelineEvent[], t: Thresholds): Kpis {
  const now = Date.now();
  const d7 = now - 7 * DAY;
  const d14 = now - 14 * DAY;
  const d30 = now - 30 * DAY;
  let awaiting = 0, awaitingStrong = 0, sent7 = 0, sent30 = 0, sentPrev7 = 0, attention = 0, approvedQueue = 0;
  let fitSum = 0, fitN = 0, prevSum = 0, prevN = 0;
  for (const r of rows) {
    if (r.state === "scored" && r.fit !== null && r.fit >= t.digestMin) {
      awaiting++;
      if (r.fit >= t.strongMin) awaitingStrong++;
    }
    if (ATTENTION_STATES.includes(r.state)) attention++;
    if (r.state === "approved") approvedQueue++;
    if (r.sentAt) {
      const ts = toDate(r.sentAt)!.getTime();
      if (ts >= d7) sent7++;
      else if (ts >= d14) sentPrev7++;
      if (ts >= d30) sent30++;
    }
    if (r.score) {
      const ts = toDate(r.score.scored_at)?.getTime() ?? 0;
      if (ts >= d7) {
        fitSum += r.score.fit;
        fitN++;
      } else if (ts >= d14) {
        prevSum += r.score.fit;
        prevN++;
      }
    }
  }
  const todayStart = startOfDay().getTime();
  const autoToday = events.filter((e) => e.event === "auto_approved" && (toDate(e.ts)?.getTime() ?? 0) >= todayStart).length;
  const series = daily(rows, 14);
  return {
    awaiting,
    awaitingStrong,
    sent7,
    sent30,
    sentPrev7,
    avgFit: fitN ? fitSum / fitN : null,
    avgFitPrev: prevN ? prevSum / prevN : null,
    attention,
    approvedQueue,
    autoToday,
    discoveredToday: series[series.length - 1]?.discovered ?? 0,
    sparkSent: series.map((p) => p.applied),
    sparkScored: series.map((p) => p.scored),
    sparkDiscovered: series.map((p) => p.passed),
  };
}

export function stateCounts(rows: JobRow[]): Map<string, number> {
  const m = new Map<string, number>();
  for (const r of rows) m.set(r.state, (m.get(r.state) ?? 0) + 1);
  return m;
}
