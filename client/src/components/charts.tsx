import { Table2 } from "lucide-react";
import { motion, useReducedMotion } from "motion/react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Area, AreaChart, Bar, BarChart, CartesianGrid, Cell, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis, type TooltipContentProps } from "recharts";
import type { CapRow, CompanyStat, DayPoint, FamilyStat, FitBin, FunnelStage, HeatCell } from "../lib/analytics";
import { cn, fmtDay, fmtNum, fmtWeekday, pct } from "../lib/format";
import { familyColor, familyMeta, STATES, ZONE_COLOR, ZONE_LABEL, type Thresholds } from "../lib/meta";
import type { JobState } from "../lib/types";
import { Card, Segmented } from "./ui";
import { useStore } from "../data/store";

/* Charts follow the dataviz method: thin marks, hairline recessive grid, one axis per plot, color by job
   (categorical = role family identity, ordinal = fit zone / funnel stage, sequential = heatmap magnitude,
   status = outcomes with icon + label), hover tooltips, and a table view on every chart. */

// ---- chart card with a table twin ------------------------------------------------------------------------------------
export interface TableSpec {
  columns: string[];
  rows: (string | number)[][];
}

export function ChartCard({
  title,
  subtitle,
  toolbar,
  table,
  children,
  className,
  delay,
}: {
  title: ReactNode;
  subtitle?: ReactNode;
  toolbar?: ReactNode;
  table?: TableSpec;
  children: ReactNode;
  className?: string;
  delay?: number;
}) {
  const [asTable, setAsTable] = useState(false);
  return (
    <Card
      title={title}
      subtitle={subtitle}
      className={className}
      delay={delay}
      action={
        <>
          {toolbar}
          {table && (
            <button
              onClick={() => setAsTable((v) => !v)}
              aria-pressed={asTable}
              title={asTable ? "Show chart" : "Show as table"}
              className={cn("grid size-8 place-items-center rounded-lg transition", asTable ? "bg-accent-soft text-accent" : "text-ink-3 hover:bg-elev-2 hover:text-ink")}
            >
              <Table2 className="size-4" />
            </button>
          )}
        </>
      }
    >
      {asTable && table ? <DataTable spec={table} /> : children}
    </Card>
  );
}

function DataTable({ spec }: { spec: TableSpec }) {
  return (
    <div className="max-h-[320px] overflow-auto rounded-xl border border-line">
      <table className="w-full text-[13px]">
        <thead className="sticky top-0 bg-elev-2">
          <tr>
            {spec.columns.map((c, i) => (
              <th key={c} className={cn("px-3 py-2 font-semibold text-ink-2", i ? "text-right" : "text-left")}>
                {c}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {spec.rows.map((r, i) => (
            <tr key={i} className="border-t border-line">
              {r.map((v, j) => (
                <td key={j} className={cn("px-3 py-1.5 text-ink", j ? "tnum text-right" : "text-left")}>
                  {typeof v === "number" ? fmtNum(v) : v}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function TipShell({ title, children }: { title: ReactNode; children: ReactNode }) {
  return (
    <div className="glass min-w-[150px] rounded-xl border border-line-strong px-3 py-2 text-[12.5px] shadow-xl">
      <p className="mb-1 font-semibold text-ink">{title}</p>
      {children}
    </div>
  );
}
function TipRow({ color, label, value }: { color: string; label: string; value: ReactNode }) {
  return (
    <p className="flex items-center gap-2 text-ink-2">
      <span className="size-2 rounded-full" style={{ background: color }} />
      <span className="flex-1">{label}</span>
      <span className="tnum font-semibold text-ink">{value}</span>
    </p>
  );
}

const axisTick = { fill: "var(--ink-3)", fontSize: 11 };

// ---- pipeline pulse: small multiples, one y-scale each (never a dual axis) ----------------------------------------------
const PULSE = [
  { key: "passed", label: "Passed filters", color: "var(--series-1)" },
  { key: "scored", label: "Scored by Claude", color: "var(--series-7)" },
  { key: "applied", label: "CVs sent", color: "var(--series-3)" },
] as const;

export function PulseChart({ data }: { data: DayPoint[] }) {
  const reduce = useReducedMotion();
  const totals = PULSE.map((s) => data.reduce((sum, d) => sum + d[s.key], 0));
  return (
    <div className="space-y-1">
      {PULSE.map((s, i) => (
        <div key={s.key} className="grid grid-cols-[112px_1fr] items-center gap-3">
          <div>
            <p className="text-[12.5px] text-ink-3">{s.label}</p>
            <p className="tnum text-[20px] font-semibold text-ink">{fmtNum(totals[i])}</p>
          </div>
          <div className="h-[68px] min-w-0">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={data} syncId="pulse" margin={{ top: 6, right: 4, bottom: 0, left: 4 }}>
                <defs>
                  <linearGradient id={`pulse-${s.key}`} x1="0" x2="0" y1="0" y2="1">
                    <stop offset="0%" stopColor={s.color} stopOpacity={0.35} />
                    <stop offset="100%" stopColor={s.color} stopOpacity={0} />
                  </linearGradient>
                </defs>
                <CartesianGrid vertical={false} stroke="var(--grid)" />
                <XAxis dataKey="key" hide={i < PULSE.length - 1} tick={axisTick} tickLine={false} axisLine={{ stroke: "var(--axis)" }} tickFormatter={(k: string) => fmtDay(k)} minTickGap={28} />
                <YAxis hide domain={[0, "dataMax"]} />
                <Tooltip
                  cursor={{ stroke: "var(--line-strong)", strokeWidth: 1 }}
                  content={(p: TooltipContentProps) => {
                    if (!p.active || !p.payload?.length) return null;
                    const d = p.payload[0].payload as DayPoint;
                    return (
                      <TipShell title={fmtWeekday(d.date)}>
                        {PULSE.map((x) => (
                          <TipRow key={x.key} color={x.color} label={x.label} value={d[x.key]} />
                        ))}
                        <TipRow color="var(--ink-3)" label="Discovered (all)" value={d.discovered} />
                      </TipShell>
                    );
                  }}
                />
                <Area
                  type="monotone"
                  dataKey={s.key}
                  stroke={s.color}
                  strokeWidth={2}
                  fill={`url(#pulse-${s.key})`}
                  isAnimationActive={!reduce}
                  animationDuration={900}
                  dot={false}
                  activeDot={{ r: 4, stroke: "var(--bg-elev)", strokeWidth: 2 }}
                />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </div>
      ))}
    </div>
  );
}

// ---- funnel --------------------------------------------------------------------------------------------------------------
const FUNNEL_COLORS = ["var(--seq-2)", "var(--seq-3)", "var(--seq-3)", "var(--seq-4)", "var(--seq-5)", "var(--seq-6)"];

export function FunnelChart({ stages }: { stages: FunnelStage[] }) {
  const max = Math.max(1, stages[0]?.count ?? 1);
  return (
    <ol className="space-y-2.5">
      {stages.map((s, i) => {
        const w = Math.max(1.5, (s.count / max) * 100);
        const prev = i ? stages[i - 1].count : null;
        return (
          <li key={s.key} className="group grid grid-cols-[110px_1fr_auto] items-center gap-3" title={s.hint}>
            <span className="truncate text-[13px] text-ink-2">{s.label}</span>
            <div className="relative h-7 overflow-hidden rounded-lg bg-elev-2/60">
              <motion.div
                className="absolute inset-y-0 left-0 rounded-lg"
                style={{ background: FUNNEL_COLORS[i] }}
                initial={{ width: 0 }}
                animate={{ width: `${w}%` }}
                transition={{ duration: 0.9, delay: 0.08 * i, ease: [0.22, 1, 0.36, 1] }}
              />
            </div>
            <span className="tnum w-[92px] text-right text-[13px]">
              <span className="font-semibold text-ink">{fmtNum(s.count)}</span>
              {prev !== null && <span className="ml-1.5 text-ink-3">{pct(s.count, prev)}</span>}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

// ---- fit histogram ---------------------------------------------------------------------------------------------------------
export function FitHistogram({ bins, t }: { bins: FitBin[]; t: Thresholds }) {
  const reduce = useReducedMotion();
  const data = bins.map((b) => ({ ...b, mid: b.from + (b.to - b.from + 1) / 2 }));
  const lo = bins[0]?.from ?? 0;
  // Thresholds can sit a few points apart (80 / 85): alternate label rows so they never collide.
  const lines = [
    { x: t.digestMin, label: "digest", offset: 6 },
    { x: t.strongMin, label: "strong", offset: 6 },
    { x: t.autoMin, label: "auto", offset: 20 },
  ];
  return (
    <div className="flex h-full flex-col">
      <div className="min-h-[236px] flex-1">
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={data} margin={{ top: 34, right: 12, bottom: 0, left: -18 }} barCategoryGap={2}>
            <CartesianGrid vertical={false} stroke="var(--grid)" />
            <XAxis dataKey="mid" type="number" domain={[lo, 100]} ticks={[...new Set([lo, 40, 60, 80, 100])].filter((x) => x >= lo)} tick={axisTick} tickLine={false} axisLine={{ stroke: "var(--axis)" }} />
            <YAxis allowDecimals={false} tick={axisTick} tickLine={false} axisLine={false} width={40} />
            <Tooltip
              cursor={{ fill: "var(--line)" }}
              content={(p: TooltipContentProps) => {
                if (!p.active || !p.payload?.length) return null;
                const b = p.payload[0].payload as FitBin;
                return (
                  <TipShell title={`Fit ${b.from}–${b.to}`}>
                    <TipRow color={ZONE_COLOR[b.zone]} label={ZONE_LABEL[b.zone]} value={b.count} />
                  </TipShell>
                );
              }}
            />
            {lines.map((l) => (
              <ReferenceLine key={l.label} x={l.x} stroke="var(--ink-3)" strokeWidth={1} label={{ value: `${l.label} ${l.x}`, position: "top", offset: l.offset, fill: "var(--ink-3)", fontSize: 11 }} />
            ))}
            {/* each bar is centred on its bin's midpoint, so it spans [from, to] and threshold lines fall on bin edges */}
            <Bar dataKey="count" radius={[4, 4, 0, 0]} isAnimationActive={!reduce} animationDuration={800}>
              {bins.map((b) => (
                <Cell key={b.from} fill={ZONE_COLOR[b.zone]} />
              ))}
            </Bar>
          </BarChart>
        </ResponsiveContainer>
      </div>
      <Legend items={(["low", "digest", "strong", "auto"] as const).map((z) => ({ color: ZONE_COLOR[z], label: ZONE_LABEL[z] }))} />
    </div>
  );
}

export function Legend({ items }: { items: { color: string; label: string }[] }) {
  return (
    <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1">
      {items.map((i) => (
        <span key={i.label} className="inline-flex items-center gap-1.5 text-[12px] text-ink-3">
          <span className="size-2.5 rounded-[3px]" style={{ background: i.color }} />
          {i.label}
        </span>
      ))}
    </div>
  );
}

// ---- role families: ranked bars, family color = identity (always direct-labeled) ---------------------------------------------
export function FamilyBars({ stats, onPick }: { stats: FamilyStat[]; onPick?: (key: string) => void }) {
  const max = Math.max(1, ...stats.map((s) => s.scored || s.active));
  return (
    <ul className="space-y-3">
      {stats.map((s, i) => {
        const m = familyMeta(s.key);
        return (
          <li key={s.key}>
            <button className="group w-full text-left" onClick={() => onPick?.(s.key)}>
              <div className="mb-1 flex items-baseline justify-between gap-2 text-[13px]">
                <span className="flex items-center gap-2 font-medium text-ink">
                  <span className="size-2.5 rounded-full" style={{ background: familyColor(s.key) }} />
                  {m.short}
                </span>
                <span className="tnum text-ink-3">
                  <span className="font-semibold text-ink">{s.scored}</span> scored · {s.strong} strong{s.avgFit !== null && ` · avg ${Math.round(s.avgFit)}`}
                </span>
              </div>
              <div className="relative h-2 overflow-hidden rounded-full bg-elev-2">
                <motion.div
                  className="absolute inset-y-0 left-0 rounded-full"
                  style={{ background: familyColor(s.key), opacity: 0.45 }}
                  initial={{ width: 0 }}
                  animate={{ width: `${(s.scored / max) * 100}%` }}
                  transition={{ duration: 0.8, delay: 0.05 * i, ease: [0.22, 1, 0.36, 1] }}
                />
                <motion.div
                  className="absolute inset-y-0 left-0 rounded-full"
                  style={{ background: familyColor(s.key) }}
                  initial={{ width: 0 }}
                  animate={{ width: `${(s.strong / max) * 100}%` }}
                  transition={{ duration: 0.8, delay: 0.05 * i + 0.15, ease: [0.22, 1, 0.36, 1] }}
                />
              </div>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

// ---- top companies -----------------------------------------------------------------------------------------------------
export function CompanyBars({ companies, onPick }: { companies: CompanyStat[]; onPick?: (c: CompanyStat) => void }) {
  const max = Math.max(1, ...companies.map((c) => c.matches));
  return (
    <ul className="space-y-1">
      {companies.map((c, i) => (
        <li key={c.norm}>
          <button onClick={() => onPick?.(c)} className="grid w-full grid-cols-[minmax(0,140px)_1fr_auto] items-center gap-3 rounded-lg px-1.5 py-1.5 text-left transition hover:bg-elev-2/70">
            <span className="truncate text-[13px] font-medium text-ink" title={c.company}>
              {c.company}
            </span>
            <span className="relative h-2 overflow-hidden rounded-full bg-elev-2">
              <motion.span
                className="absolute inset-y-0 left-0 rounded-full"
                style={{ background: "var(--series-1)" }}
                initial={{ width: 0 }}
                animate={{ width: `${(c.matches / max) * 100}%` }}
                transition={{ duration: 0.7, delay: 0.03 * i }}
              />
            </span>
            <span className="flex items-center gap-2 text-[12.5px]">
              <span className="tnum w-5 text-right font-semibold text-ink">{c.matches}</span>
              <span className="tnum w-12 text-right text-ink-3">best {c.best}</span>
              <CapDots used={c.applied30} approved={c.approved} />
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}

export function CapDots({ used, approved }: { used: number; approved: number }) {
  const cap = useStore().companyCap;
  return (
    <span className="inline-flex gap-1" title={`${used} sent + ${approved} approved of ${cap} per 30 days`}>
      {Array.from({ length: cap }, (_, i) => (
        <span
          key={i}
          className="size-2 rounded-full"
          style={{
            background: i < used ? "var(--good)" : i < used + approved ? "var(--accent-2)" : "transparent",
            boxShadow: "inset 0 0 0 1.5px " + (i < used ? "var(--good)" : i < used + approved ? "var(--accent-2)" : "var(--line-strong)"),
          }}
        />
      ))}
    </span>
  );
}

// ---- heatmap ---------------------------------------------------------------------------------------------------------------
const HEAT = ["var(--seq-empty)", "var(--seq-2)", "var(--seq-3)", "var(--seq-4)", "var(--seq-5)", "var(--seq-6)"];

export function Heatmap({ cols, unit }: { cols: HeatCell[][]; unit: string }) {
  const [hover, setHover] = useState<HeatCell | null>(null);
  const wrap = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(560);
  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setWidth(e.contentRect.width));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const gap = 3;
  const cell = Math.max(11, Math.min(26, Math.floor((width - 30) / cols.length) - gap));
  const days = cols.flat().filter((c) => !c.future);
  const max = Math.max(1, ...days.map((c) => c.count));
  const level = (n: number) => (n === 0 ? 0 : Math.min(5, 1 + Math.floor((n / max) * 4.999)));
  const months = useMemo(() => {
    const out: { i: number; label: string }[] = [];
    let last = -1;
    cols.forEach((col, i) => {
      const m = col[0].date.getMonth();
      if (m !== last) {
        out.push({ i, label: col[0].date.toLocaleString("en", { month: "short" }) });
        last = m;
      }
    });
    return out.filter((m, k) => k === 0 || m.i - out[k - 1].i >= 2);
  }, [cols]);
  const total = days.reduce((s, c) => s + c.count, 0);
  const active = days.filter((c) => c.count > 0);
  const busiest = days.reduce<HeatCell | null>((b, c) => (!b || c.count > b.count ? c : b), null);
  let streak = 0;
  for (let i = days.length - 1; i >= 0 && days[i].count > 0; i--) streak++;
  const firstActive = days.findIndex((c) => c.count > 0);
  const span = firstActive < 0 ? 0 : days.length - firstActive;
  return (
    <div ref={wrap}>
      <div className="overflow-x-auto">
        <svg width={cols.length * (cell + gap) + 30} height={7 * (cell + gap) + 20} role="img" aria-label={`Daily ${unit} heatmap`}>
          {months.map((m) => (
            <text key={m.i} x={30 + m.i * (cell + gap)} y={10} fill="var(--ink-3)" fontSize={11}>
              {m.label}
            </text>
          ))}
          {["Mon", "", "Wed", "", "Fri", "", ""].map((d, i) =>
            d ? (
              <text key={i} x={0} y={18 + i * (cell + gap) + cell / 2 + 4} fill="var(--ink-3)" fontSize={10}>
                {d}
              </text>
            ) : null,
          )}
          {cols.map((col, ci) =>
            col.map((c, ri) => (
              <motion.rect
                key={c.key}
                x={30 + ci * (cell + gap)}
                y={18 + ri * (cell + gap)}
                width={cell}
                height={cell}
                rx={Math.min(5, cell / 4)}
                fill={c.future ? "transparent" : HEAT[level(c.count)]}
                stroke={hover?.key === c.key ? "var(--ink)" : "transparent"}
                strokeWidth={1.5}
                initial={{ opacity: 0, scale: 0.6 }}
                animate={{ opacity: c.future ? 0 : 1, scale: 1 }}
                transition={{ delay: ci * 0.012, duration: 0.3 }}
                onMouseEnter={() => setHover(c)}
                onMouseLeave={() => setHover(null)}
                style={{ transformOrigin: "center", transformBox: "fill-box" }}
              >
                <title>{`${fmtWeekday(c.date)}: ${c.count} ${unit}`}</title>
              </motion.rect>
            )),
          )}
        </svg>
      </div>
      <div className="mt-2 flex items-center justify-between text-[12px] text-ink-3">
        <span className="tnum">{hover ? `${fmtWeekday(hover.date)} · ${hover.count} ${unit}` : `${fmtNum(total)} ${unit} in ${cols.length} weeks`}</span>
        <span className="flex items-center gap-1">
          Less
          {HEAT.map((h, i) => (
            <span key={i} className="size-2.5 rounded-[3px]" style={{ background: h }} />
          ))}
          More
        </span>
      </div>
      <dl className="mt-4 grid grid-cols-2 gap-3 border-t border-line pt-4 sm:grid-cols-4">
        <MiniStat label="Active days" value={`${active.length}`} />
        <MiniStat label="Avg per active day" value={active.length ? (total / active.length).toFixed(1) : "-"} />
        <MiniStat label="Busiest day" value={busiest && busiest.count ? `${busiest.count}` : "-"} hint={busiest && busiest.count ? fmtWeekday(busiest.date) : undefined} />
        <MiniStat label="Current streak" value={`${streak} day${streak === 1 ? "" : "s"}`} hint={span ? `tracking for ${span} days` : undefined} />
      </dl>
    </div>
  );
}

function MiniStat({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div>
      <dt className="text-[11.5px] text-ink-3">{label}</dt>
      <dd className="tnum text-[18px] font-semibold text-ink">{value}</dd>
      {hint && <dd className="text-[11.5px] text-ink-3">{hint}</dd>}
    </div>
  );
}

// ---- outcomes: one segmented bar, status colors with icon + label ------------------------------------------------------------
export function OutcomeBar({ counts }: { counts: { state: JobState; count: number }[] }) {
  const total = counts.reduce((s, c) => s + c.count, 0);
  const color = (s: JobState) =>
    ({ applied: "var(--good)", needs_input: "var(--warning)", needs_manual: "var(--warning)", easy_apply_manual: "var(--serious)", failed: "var(--critical)", approved: "var(--accent-2)" })[s as string] ?? "var(--ink-3)";
  if (!total) return <p className="text-sm text-ink-3">No apply attempts yet.</p>;
  return (
    <div>
      <div className="flex h-3 gap-[2px] overflow-hidden rounded-full">
        {counts
          .filter((c) => c.count)
          .map((c, i) => (
            <motion.span
              key={c.state}
              className="h-full first:rounded-l-full last:rounded-r-full"
              style={{ background: color(c.state) }}
              initial={{ flexGrow: 0 }}
              animate={{ flexGrow: c.count }}
              transition={{ duration: 0.8, delay: 0.05 * i }}
              title={`${STATES[c.state].label}: ${c.count}`}
            />
          ))}
      </div>
      <ul className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-3">
        {counts.map((c) => {
          const Icon = STATES[c.state].icon;
          return (
            <li key={c.state} className="flex items-center gap-2 text-[12.5px] text-ink-2">
              <Icon className="size-3.5" style={{ color: color(c.state) }} />
              <span className="flex-1 truncate">{STATES[c.state].label}</span>
              <span className="tnum font-semibold text-ink">{c.count}</span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

// ---- cap meter ---------------------------------------------------------------------------------------------------------------
export function CapList({ caps }: { caps: CapRow[] }) {
  const cap = useStore().companyCap;
  if (!caps.length) return <p className="text-sm text-ink-3">No company has a CV sent in the last 30 days.</p>;
  return (
    <ul className="divide-y divide-line">
      {caps.map((c) => (
        <li key={c.norm} className="flex items-center gap-3 py-2">
          <span className="min-w-0 flex-1 truncate text-[13px] font-medium text-ink">{c.company}</span>
          <CapDots used={c.used} approved={c.approved} />
          <span className="w-28 text-right text-[12px] text-ink-3">{c.freesOn ? `frees ${fmtDay(c.freesOn)}` : `${Math.max(0, cap - c.used - c.approved)} slot${cap - c.used - c.approved === 1 ? "" : "s"} left`}</span>
        </li>
      ))}
    </ul>
  );
}

export function MetricToggle<T extends string>({ value, onChange, options, label }: { value: T; onChange: (v: T) => void; options: { value: T; label: string }[]; label: string }) {
  return <Segmented label={label} options={options} value={value} onChange={onChange} />;
}
