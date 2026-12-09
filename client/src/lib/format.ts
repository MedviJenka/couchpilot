const DAY = 86_400_000;

export function toDate(iso: string | null | undefined): Date | null {
  if (!iso) return null;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** Local calendar day key, YYYY-MM-DD. */
export function dayKey(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

export function isoDayKey(iso: string | null | undefined): string | null {
  const d = toDate(iso);
  return d ? dayKey(d) : null;
}

export function startOfDay(d = new Date()): Date {
  const x = new Date(d);
  x.setHours(0, 0, 0, 0);
  return x;
}

export function daysAgo(n: number, from = new Date()): Date {
  return new Date(from.getTime() - n * DAY);
}

/** Last `n` local days ending today, oldest first. */
export function lastDays(n: number): Date[] {
  const today = startOfDay();
  return Array.from({ length: n }, (_, i) => new Date(today.getTime() - (n - 1 - i) * DAY));
}

const rtf = new Intl.RelativeTimeFormat("en", { numeric: "auto" });

export function relTime(iso: string | null | undefined, now = Date.now()): string {
  const d = toDate(iso);
  if (!d) return "-";
  const s = Math.round((d.getTime() - now) / 1000);
  const a = Math.abs(s);
  if (a < 45) return "just now";
  if (a < 3600) return rtf.format(Math.round(s / 60), "minute");
  if (a < 86400) return rtf.format(Math.round(s / 3600), "hour");
  if (a < 86400 * 30) return rtf.format(Math.round(s / 86400), "day");
  if (a < 86400 * 365) return rtf.format(Math.round(s / (86400 * 30)), "month");
  return rtf.format(Math.round(s / (86400 * 365)), "year");
}

const dtf = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short" });
const dtfTime = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
const dtfWeekday = new Intl.DateTimeFormat("en-GB", { weekday: "short", day: "numeric", month: "short" });

export function fmtDay(iso: string | Date | null | undefined): string {
  const d = iso instanceof Date ? iso : toDate(iso);
  return d ? dtf.format(d) : "-";
}
export function fmtDateTime(iso: string | null | undefined): string {
  const d = toDate(iso);
  return d ? dtfTime.format(d) : "-";
}
export function fmtWeekday(d: Date): string {
  return dtfWeekday.format(d);
}

const nf = new Intl.NumberFormat("en");
export function fmtNum(n: number): string {
  return nf.format(n);
}
export function pct(part: number, whole: number): string {
  if (!whole) return "0%";
  const p = (part / whole) * 100;
  return `${p < 10 && p > 0 ? p.toFixed(1) : Math.round(p)}%`;
}

export function greeting(d = new Date()): string {
  const h = d.getHours();
  if (h < 5) return "Late night";
  if (h < 12) return "Good morning";
  if (h < 18) return "Good afternoon";
  return "Good evening";
}

export function parseGaps(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const v = JSON.parse(raw) as unknown;
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

export function cn(...parts: (string | false | null | undefined)[]): string {
  return parts.filter(Boolean).join(" ");
}

export function truncate(s: string | null | undefined, n: number): string {
  if (!s) return "";
  return s.length <= n ? s : `${s.slice(0, n - 1)}…`;
}
