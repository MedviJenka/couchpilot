import { ArrowRight, Layers, Radio, Send, Sparkles, TriangleExclamationPoint } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useMemo, useState, type ReactNode } from "react";
import { Link, useNavigate } from "react-router";
import { CapDots, ChartCard, CompanyBars, FamilyBars, FitHistogram, FunnelChart, Heatmap, MetricToggle, OutcomeBar, PulseChart } from "../components/charts";
import { PageHeader } from "../components/Shell";
import { AnimatedNumber, Button, Card, Segmented, Skeleton, Sparkline, StateBadge } from "../components/ui";
import { useStore } from "../data/store";
import { companyStats, daily, familyStats, fitHistogram, funnel, heatmap, kpis, type HeatMetric, type Period } from "../lib/analytics";
import { cn, fmtNum, greeting, relTime } from "../lib/format";
import { familyMeta, STATES } from "../lib/meta";
import { useJobDrawer } from "../lib/nav";
import { usePrefs } from "../lib/prefs";
import type { JobState } from "../lib/types";

export default function Cockpit() {
  const { rows, data, thresholds, loading, source, companyCap } = useStore();
  const prefs = usePrefs();
  const [period, setPeriod] = useState<Period>(30);
  const [heat, setHeat] = useState<HeatMetric>("scored");
  const navigate = useNavigate();
  const drawer = useJobDrawer();

  const k = useMemo(() => kpis(rows, data?.events ?? [], thresholds), [rows, data, thresholds]);
  const stages = useMemo(() => funnel(rows, period), [rows, period]);
  const pulse = useMemo(() => daily(rows, period === 0 ? 90 : Math.max(period, 14)), [rows, period]);
  const bins = useMemo(() => fitHistogram(rows, thresholds, period), [rows, thresholds, period]);
  const fams = useMemo(() => familyStats(rows, thresholds, period), [rows, thresholds, period]);
  const companies = useMemo(() => companyStats(rows, thresholds, period).slice(0, 8), [rows, thresholds, period]);
  const cells = useMemo(() => heatmap(rows, heat, 18), [rows, heat]);
  const outcomes = useMemo(() => {
    const order: JobState[] = ["applied", "approved", "needs_input", "needs_manual", "easy_apply_manual", "failed"];
    return order.map((state) => ({ state, count: rows.filter((r) => r.state === state).length }));
  }, [rows]);

  if (loading) return <CockpitSkeleton />;

  const name = prefs.displayName || (source === "demo" ? "pilot" : "");
  const periodLabel = period === 0 ? "all time" : `last ${period} days`;
  const sentDelta = k.sent7 - k.sentPrev7;
  const fitDelta = k.avgFit !== null && k.avgFitPrev !== null ? k.avgFit - k.avgFitPrev : null;

  return (
    <>
      <PageHeader
        eyebrow={new Date().toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" })}
        title={
          <>
            {greeting()}
            {name ? `, ${name}` : ""}.
          </>
        }
        subtitle={
          <>
            {k.awaitingStrong > 0 ? (
              <>
                <b className="font-semibold text-ink">{k.awaitingStrong} strong match{k.awaitingStrong === 1 ? "" : "es"}</b> waiting for your call.{" "}
              </>
            ) : k.awaiting > 0 ? (
              <>
                <b className="font-semibold text-ink">{k.awaiting}</b> scored matches waiting.{" "}
              </>
            ) : (
              "Nothing waiting for a decision. "
            )}
            {k.sent7} CV{k.sent7 === 1 ? "" : "s"} sent this week{k.attention ? `, ${k.attention} need${k.attention === 1 ? "s" : ""} you by hand` : ""}.
          </>
        }
        actions={
          <>
            <Segmented<Period>
              label="Period"
              value={period}
              onChange={setPeriod}
              options={[
                { value: 7, label: "7d" },
                { value: 30, label: "30d" },
                { value: 90, label: "90d" },
                { value: 0, label: "All" },
              ]}
            />
            <Button variant="primary" icon={<Layers className="size-4" />} onClick={() => navigate("/triage")}>
              Start triage
            </Button>
          </>
        }
      />

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Kpi
          delay={0}
          icon={<Sparkles className="size-4" />}
          label="Awaiting your call"
          value={k.awaiting}
          sub={`${k.awaitingStrong} strong (fit ≥ ${thresholds.strongMin})`}
          spark={k.sparkScored}
          color="var(--series-7)"
          to="/triage"
        />
        <Kpi
          delay={0.05}
          icon={<Send className="size-4" />}
          label="CVs sent · 7 days"
          value={k.sent7}
          sub={
            <>
              <Delta value={sentDelta} /> vs previous week · {k.sent30} in 30 days
            </>
          }
          spark={k.sparkSent}
          color="var(--series-3)"
          to="/applications"
        />
        <Kpi
          delay={0.1}
          icon={<Sparkles className="size-4" />}
          label="Average fit · 7 days"
          value={k.avgFit ?? 0}
          decimals={0}
          empty={k.avgFit === null}
          sub={
            <>
              {fitDelta !== null ? (
                <>
                  <Delta value={Math.round(fitDelta)} /> vs previous week
                </>
              ) : (
                "No scores this week"
              )}
              {" · "}
              {k.discoveredToday} discovered today
            </>
          }
          spark={k.sparkDiscovered}
          sparkLabel="Jobs that passed the filters, per day (14 days)"
          color="var(--series-1)"
          to="/jobs"
        />
        <Kpi
          delay={0.15}
          icon={<TriangleExclamationPoint className="size-4" />}
          label="Needs you by hand"
          value={k.attention}
          sub={`${k.approvedQueue} approved, waiting for /cpilot:apply · ${k.autoToday} auto-approved today`}
          tone={k.attention ? "warning" : undefined}
          to="/applications"
        />
      </div>

      <div className="mt-4 grid grid-cols-1 gap-4 xl:grid-cols-12">
        <ChartCard
          className="xl:col-span-5"
          delay={0.1}
          title="Funnel"
          subtitle={`Jobs first seen in the ${periodLabel}, by the furthest stage reached`}
          table={{ columns: ["Stage", "Jobs", "Of previous"], rows: stages.map((s, i) => [s.label, s.count, i ? `${Math.round((s.count / Math.max(1, stages[i - 1].count)) * 100)}%` : "-"]) }}
        >
          <FunnelChart stages={stages} />
        </ChartCard>
        <ChartCard
          className="xl:col-span-7"
          delay={0.15}
          title="Pipeline pulse"
          subtitle="Per day. Each row has its own scale."
          table={{ columns: ["Day", "Discovered", "Passed", "Scored", "Sent"], rows: pulse.map((p) => [p.key, p.discovered, p.passed, p.scored, p.applied]) }}
        >
          <PulseChart data={pulse} />
        </ChartCard>

        <ChartCard
          className="xl:col-span-7"
          delay={0.2}
          title="Fit distribution"
          subtitle={`Claude's fit scores, ${periodLabel}. Lines mark your digest, strong and auto-apply thresholds.`}
          table={{ columns: ["Fit", "Jobs"], rows: bins.map((b) => [`${b.from}–${b.to}`, b.count]) }}
        >
          <FitHistogram bins={bins} t={thresholds} />
        </ChartCard>
        <ChartCard
          className="xl:col-span-5"
          delay={0.25}
          title="Role families"
          subtitle="Scored jobs per family; the solid part is strong matches"
          table={{ columns: ["Family", "Active", "Scored", "Strong", "Sent", "Avg fit"], rows: fams.map((f) => [familyMeta(f.key).label, f.active, f.scored, f.strong, f.applied, f.avgFit ? Math.round(f.avgFit) : "-"]) }}
        >
          {fams.length ? <FamilyBars stats={fams} onPick={(key) => navigate(`/jobs?family=${key}`)} /> : <p className="text-sm text-ink-3">No scored jobs in this period.</p>}
        </ChartCard>

        <ChartCard
          className="xl:col-span-7"
          delay={0.3}
          title="Activity"
          subtitle="Daily, last 18 weeks"
          toolbar={
            <MetricToggle<HeatMetric>
              label="Heatmap metric"
              value={heat}
              onChange={setHeat}
              options={[
                { value: "scored", label: "Scored" },
                { value: "applied", label: "Sent" },
                { value: "discovered", label: "Discovered" },
              ]}
            />
          }
          table={{ columns: ["Day", "Count"], rows: cells.flat().filter((c) => !c.future && c.count).map((c) => [c.key, c.count]) }}
        >
          <Heatmap cols={cells} unit={heat === "applied" ? "CVs sent" : heat === "scored" ? "jobs scored" : "jobs discovered"} />
        </ChartCard>
        <LiveFeed className="xl:col-span-5" onOpen={drawer.open} />

        <ChartCard
          className="xl:col-span-7"
          delay={0.35}
          title="Top companies"
          subtitle={`Matches with fit ≥ ${thresholds.digestMin}, ${periodLabel}. Dots: CVs sent / approved of the ${companyCap}-per-30-days cap.`}
          table={{ columns: ["Company", "Matches", "Strong", "Best fit", "Sent 30d"], rows: companies.map((c) => [c.company, c.matches, c.strong, c.best, c.applied30]) }}
        >
          {companies.length ? (
            <CompanyBars companies={companies} onPick={(c) => navigate(`/jobs?q=${encodeURIComponent(c.company)}`)} />
          ) : (
            <p className="text-sm text-ink-3">No matches above the digest threshold in this period.</p>
          )}
          <div className="mt-3 flex items-center gap-3 text-[12px] text-ink-3">
            <CapDots used={1} approved={1} /> sent · approved
          </div>
        </ChartCard>
        <Card className="xl:col-span-5" delay={0.4} title="Apply outcomes" subtitle="Where every approved job ended up">
          <OutcomeBar counts={outcomes} />
          <SentByCv />
          <Link to="/applications" className="mt-4 inline-flex items-center gap-1 text-[13px] font-medium text-accent hover:underline">
            Open applications <ArrowRight className="size-3.5" />
          </Link>
        </Card>
      </div>
    </>
  );
}

function SentByCv() {
  const { rows, data } = useStore();
  const { byCv, total, auto } = useMemo(() => {
    const autoIds = new Set((data?.events ?? []).filter((e) => e.event === "auto_approved").map((e) => Number(e.job_id)));
    const m = new Map<string, number>();
    let t = 0;
    let a = 0;
    for (const r of rows) {
      if (!r.sentAt) continue;
      const cv = r.apps.find((x) => x.status === "applied")?.cv_variant ?? r.score?.cv_variant ?? "?";
      m.set(cv, (m.get(cv) ?? 0) + 1);
      t++;
      if (autoIds.has(r.id)) a++;
    }
    return { byCv: [...m.entries()].sort((x, y) => y[1] - x[1]), total: t, auto: a };
  }, [rows, data]);
  if (!total) return null;
  const max = Math.max(...byCv.map(([, n]) => n));
  return (
    <div className="mt-5 border-t border-line pt-4">
      <div className="mb-2 flex items-baseline justify-between">
        <p className="text-[12px] font-semibold tracking-wide text-ink-3 uppercase">Sent by CV variant</p>
        <p className="text-[12px] text-ink-3">
          {Math.round((auto / total) * 100)}% auto-approved
        </p>
      </div>
      <ul className="space-y-1.5">
        {byCv.map(([cv, n], i) => (
          <li key={cv} className="grid grid-cols-[64px_1fr_28px] items-center gap-3 text-[12.5px]">
            <span className="font-medium text-ink-2">{cv}</span>
            <span className="relative h-2 overflow-hidden rounded-full bg-elev-2">
              <motion.span className="absolute inset-y-0 left-0 rounded-full" style={{ background: "var(--series-1)" }} initial={{ width: 0 }} animate={{ width: `${(n / max) * 100}%` }} transition={{ duration: 0.7, delay: 0.05 * i }} />
            </span>
            <span className="tnum text-right font-semibold text-ink">{n}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function Delta({ value }: { value: number }) {
  if (!value) return <span className="text-ink-3">±0</span>;
  return (
    <span className={cn("font-semibold", value > 0 ? "text-good-ink" : "text-ink-2")}>
      {value > 0 ? "▲" : "▼"} {Math.abs(value)}
    </span>
  );
}

function Kpi({
  icon,
  label,
  value,
  sub,
  spark,
  sparkLabel,
  color,
  to,
  delay,
  decimals,
  empty,
  tone,
}: {
  icon: ReactNode;
  label: string;
  value: number;
  sub: ReactNode;
  spark?: number[];
  sparkLabel?: string;
  color?: string;
  to: string;
  delay: number;
  decimals?: number;
  empty?: boolean;
  tone?: "warning";
}) {
  return (
    <motion.div initial={{ opacity: 0, y: 14 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.45, delay, ease: [0.22, 1, 0.36, 1] }}>
      <Link
        to={to}
        className="card group relative flex h-full flex-col overflow-hidden p-5 transition-[transform,border-color] duration-300 hover:-translate-y-0.5 hover:border-line-strong"
      >
        <div className="flex items-center gap-2 text-[13px] font-medium text-ink-3">
          <span
            className="grid size-7 place-items-center rounded-lg"
            style={
              tone === "warning"
                ? { background: "color-mix(in oklab, var(--warning) 18%, transparent)", color: "var(--warning-ink)" }
                : { background: "var(--accent-soft)", color: "var(--accent)" }
            }
          >
            {icon}
          </span>
          {label}
          <ArrowRight className="ml-auto size-4 -translate-x-1 opacity-0 transition group-hover:translate-x-0 group-hover:opacity-100" />
        </div>
        <div className="mt-3 text-[34px] leading-none font-semibold tracking-tight text-ink">{empty ? "-" : <AnimatedNumber value={value} decimals={decimals} />}</div>
        <p className="mt-2 text-[12.5px] text-ink-3">{sub}</p>
        {spark && (
          <div className="mt-3" title={sparkLabel ?? "last 14 days"}>
            <Sparkline data={spark} color={color} height={34} />
          </div>
        )}
      </Link>
    </motion.div>
  );
}

function LiveFeed({ className, onOpen }: { className?: string; onOpen: (id: number) => void }) {
  const { data, byId, source, sync, mode } = useStore();
  const events = useMemo(() => (data?.events ?? []).filter((e) => e.event !== "excluded").slice(-11).reverse(), [data]);
  return (
    <Card
      className={className}
      delay={0.32}
      title={
        <span className="flex items-center gap-2">
          Live feed
          <Radio className={cn("size-4", sync === "live" || source === "demo" ? "text-accent" : "text-ink-3")} />
        </span>
      }
      subtitle={source === "live" ? (sync === "live" ? (mode === "local" ? "Streaming from the local database" : "Streaming from Supabase Realtime") : "Updates on refresh") : "Demo: simulated events"}
    >
      <ul className="-mx-1.5 space-y-0.5">
        <AnimatePresence initial={false}>
          {events.map((e) => {
            const job = e.job_id != null ? byId.get(Number(e.job_id)) : undefined;
            const st = e.event.startsWith("state:") ? (e.event.slice(6) as JobState) : null;
            let discover: { new?: number } | null = null;
            if (e.event === "discover" && e.detail) {
              try {
                discover = JSON.parse(e.detail) as { new?: number };
              } catch {
                discover = null;
              }
            }
            return (
              <motion.li key={e.id} layout initial={{ opacity: 0, y: -10, backgroundColor: "var(--accent-soft)" }} animate={{ opacity: 1, y: 0, backgroundColor: "rgba(0,0,0,0)" }} transition={{ duration: 0.6 }} className="rounded-lg">
                <button disabled={!job} onClick={() => job && onOpen(job.id)} className="flex w-full items-center gap-2.5 rounded-lg px-1.5 py-1.5 text-left enabled:hover:bg-elev-2/70">
                  <span className="w-[92px] shrink-0">
                    {st && STATES[st] ? (
                      <StateBadge state={st} short />
                    ) : (
                      <span className="text-[12px] font-medium text-ink-3">{e.event === "auto_approved" ? "Auto ✓" : e.event === "discover" ? "Discover" : e.event}</span>
                    )}
                  </span>
                  <span className="min-w-0 flex-1 truncate text-[13px] text-ink-2">
                    {job ? (
                      <>
                        <span className="font-medium text-ink">{job.company}</span> · {job.title}
                      </>
                    ) : discover ? (
                      `Discovery run: ${fmtNum(discover.new ?? 0)} new`
                    ) : (
                      (e.detail ?? "")
                    )}
                  </span>
                  <span className="shrink-0 text-[11.5px] text-ink-3">{relTime(e.ts)}</span>
                </button>
              </motion.li>
            );
          })}
        </AnimatePresence>
        {!events.length && <li className="px-1.5 py-6 text-center text-sm text-ink-3">No events yet.</li>}
      </ul>
    </Card>
  );
}

function CockpitSkeleton() {
  return (
    <div className="space-y-4 pt-4">
      <Skeleton className="h-10 w-72" />
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {[0, 1, 2, 3].map((i) => (
          <Skeleton key={i} className="h-40 rounded-2xl" />
        ))}
      </div>
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-12">
        <Skeleton className="h-72 rounded-2xl xl:col-span-5" />
        <Skeleton className="h-72 rounded-2xl xl:col-span-7" />
      </div>
    </div>
  );
}
