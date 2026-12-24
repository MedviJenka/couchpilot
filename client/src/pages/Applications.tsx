import { ArrowUpRight, CircleCheckBig, Clock, Send, Zap } from "lucide-react";
import { motion } from "motion/react";
import { useMemo } from "react";
import { CapList, OutcomeBar } from "../components/charts";
import { PageHeader } from "../components/Shell";
import { AnimatedNumber, Badge, Card, Copy, EmptyState, FamilyChip, FitPill, StateBadge } from "../components/ui";
import { useStore } from "../data/store";
import { companyCaps } from "../lib/analytics";
import { fmtDateTime, fmtWeekday, relTime, toDate, truncate } from "../lib/format";
import { route, safeHref, STATES, openUrl } from "../lib/meta";
import { useJobDrawer } from "../lib/nav";
import type { JobRow, JobState } from "../lib/types";

const BOARD: { state: JobState; title: string; help: string }[] = [
  { state: "needs_input", title: "Needs an answer", help: "Add the answer to config/answers.yaml, then approve again." },
  { state: "needs_manual", title: "Apply by hand", help: "CAPTCHA, account or an unusual form stopped the agent." },
  { state: "easy_apply_manual", title: "Easy Apply", help: "LinkedIn Easy Apply is never automated." },
  { state: "failed", title: "Failed", help: "The attempt did not confirm. Check before retrying." },
];

export default function Applications() {
  const { rows, data, thresholds, companyCap } = useStore();
  const drawer = useJobDrawer();

  const sent = useMemo(() => rows.filter((r) => r.sentAt).sort((a, b) => b.sentAt!.localeCompare(a.sentAt!)), [rows]);
  const autoIds = useMemo(() => new Set((data?.events ?? []).filter((e) => e.event === "auto_approved").map((e) => Number(e.job_id))), [data]);
  const byDay = useMemo(() => {
    const groups: { day: string; date: Date; items: JobRow[] }[] = [];
    for (const r of sent.slice(0, 120)) {
      const d = toDate(r.sentAt)!;
      const key = d.toDateString();
      const g = groups.at(-1);
      if (g && g.day === key) g.items.push(r);
      else groups.push({ day: key, date: d, items: [r] });
    }
    return groups;
  }, [sent]);
  const caps = useMemo(() => companyCaps(rows, companyCap), [rows, companyCap]);
  const approved = useMemo(() => rows.filter((r) => r.state === "approved").sort((a, b) => (b.fit ?? 0) - (a.fit ?? 0)), [rows]);
  const board = useMemo(() => BOARD.map((b) => ({ ...b, items: rows.filter((r) => r.state === b.state).sort((a, z) => z.updated_at.localeCompare(a.updated_at)) })), [rows]);
  const outcomes = useMemo(
    () => (["applied", "approved", "needs_input", "needs_manual", "easy_apply_manual", "failed"] as JobState[]).map((state) => ({ state, count: rows.filter((r) => r.state === state).length })),
    [rows],
  );
  const since30 = Date.now() - 30 * 86_400_000;
  const sent30 = sent.filter((r) => toDate(r.sentAt)!.getTime() >= since30).length;
  const attention = board.reduce((s, b) => s + b.items.length, 0);

  return (
    <>
      <PageHeader eyebrow="Applications" title="Sent, queued and stuck" subtitle="Every CV that went out, what is waiting for /cpilot:apply, and what needs your hands." />

      <div className="mb-4 grid grid-cols-1 gap-4 sm:grid-cols-3">
        <Stat icon={<Send className="size-4" />} label="CVs sent · 30 days" value={sent30} sub={`${sent.length} all time`} />
        <Stat icon={<Clock className="size-4" />} label="Approved, waiting" value={approved.length} sub="Next /cpilot:apply run submits these" />
        <Stat icon={<Zap className="size-4" />} label="Needs you" value={attention} sub="Manual applies, missing answers, failures" warn={attention > 0} />
      </div>

      <div className="grid grid-cols-1 gap-4 xl:grid-cols-12">
        <div className="space-y-4 xl:col-span-8">
          <Card title="Needs you" subtitle="Jobs the apply agent could not finish. Apply by hand, then record it from the CLI." delay={0.05}>
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              {board.map((col) => {
                const Icon = STATES[col.state].icon;
                return (
                  <div key={col.state} className="rounded-2xl border border-line bg-elev-2/40 p-3">
                    <div className="mb-2 flex items-center gap-2">
                      <StateBadge state={col.state} short />
                      <span className="text-[13px] font-semibold text-ink">{col.title}</span>
                      <span className="tnum ml-auto text-[12.5px] text-ink-3">{col.items.length}</span>
                    </div>
                    <p className="mb-2 text-[12px] text-ink-3">{col.help}</p>
                    {col.items.length === 0 ? (
                      <p className="flex items-center gap-1.5 py-3 text-[12.5px] text-ink-3">
                        <Icon className="size-3.5" /> Nothing here
                      </p>
                    ) : (
                      <ul className="space-y-2">
                        {col.items.slice(0, 6).map((r) => (
                          <ManualCard key={r.id} r={r} onOpen={() => drawer.open(r.id)} />
                        ))}
                        {col.items.length > 6 && <li className="text-[12px] text-ink-3">+{col.items.length - 6} more in Jobs</li>}
                      </ul>
                    )}
                  </div>
                );
              })}
            </div>
          </Card>

          <Card title="Sent CVs" subtitle="Newest first. “Auto” means auto-approved at fit ≥ your auto threshold." delay={0.1}>
            {byDay.length === 0 ? (
              <EmptyState icon={<Send className="size-5" />} title="No CVs sent yet" body="Approved jobs are submitted by /cpilot:apply; they show up here with their evidence." />
            ) : (
              <div className="space-y-5">
                {byDay.map((g, gi) => (
                  <div key={g.day}>
                    <p className="mb-2 text-[12px] font-semibold tracking-wide text-ink-3 uppercase">
                      {fmtWeekday(g.date)} · {g.items.length}
                    </p>
                    <ol className="relative space-y-1 border-l border-line pl-4">
                      {g.items.map((r, i) => (
                        <motion.li
                          key={r.id}
                          initial={{ opacity: 0, x: -6 }}
                          animate={{ opacity: 1, x: 0 }}
                          transition={{ delay: Math.min(gi * 4 + i, 30) * 0.02 }}
                          className="relative"
                        >
                          <span className="absolute -left-[21px] top-3 size-2.5 rounded-full border-2 border-elev" style={{ background: "var(--good)" }} />
                          <button onClick={() => drawer.open(r.id)} className="flex w-full flex-wrap items-center gap-x-3 gap-y-1 rounded-lg px-2 py-2 text-left hover:bg-elev-2/60">
                            <span className="min-w-0 flex-1">
                              <span className="block truncate text-[14px] font-medium text-ink">
                                {r.company} <span className="font-normal text-ink-3">·</span> {r.title}
                              </span>
                              <span className="block truncate text-[12px] text-ink-3">
                                {fmtDateTime(r.sentAt)} · {route(r)}
                                {r.apps.find((a) => a.status === "applied")?.evidence ? ` · ${truncate(r.apps.find((a) => a.status === "applied")!.evidence, 48)}` : ""}
                              </span>
                            </span>
                            <FamilyChip family={r.score?.role_family ?? r.role_family} />
                            {r.score && <Badge tone="brand">CV {r.score.cv_variant}</Badge>}
                            {autoIds.has(r.id) && <Badge tone="info">Auto</Badge>}
                            <FitPill fit={r.fit} t={thresholds} />
                          </button>
                        </motion.li>
                      ))}
                    </ol>
                  </div>
                ))}
              </div>
            )}
          </Card>
        </div>

        <div className="space-y-4 xl:col-span-4">
          <Card title="Outcomes" subtitle="Current state of every approved job" delay={0.12}>
            <OutcomeBar counts={outcomes} />
          </Card>
          <Card title="Company caps" subtitle={`At most ${companyCap} applications per company in 30 days`} delay={0.16}>
            <CapList caps={caps} />
          </Card>
          <Card title="Approved queue" subtitle="Submitted by the next /cpilot:apply run" delay={0.2}>
            {approved.length === 0 ? (
              <p className="text-sm text-ink-3">Empty. Approve matches in Triage.</p>
            ) : (
              <ul className="divide-y divide-line">
                {approved.slice(0, 15).map((r) => (
                  <li key={r.id}>
                    <button onClick={() => drawer.open(r.id)} className="flex w-full items-center gap-3 py-2 text-left">
                      <FitPill fit={r.fit} t={thresholds} />
                      <span className="min-w-0 flex-1 truncate text-[13px] text-ink">
                        {r.company} · <span className="text-ink-2">{r.title}</span>
                      </span>
                      <span className="text-[11.5px] text-ink-3">{relTime(r.updated_at)}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>
      </div>
    </>
  );
}

function Stat({ icon, label, value, sub, warn }: { icon: React.ReactNode; label: string; value: number; sub: string; warn?: boolean }) {
  return (
    <motion.div initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} className="card p-5">
      <p className="flex items-center gap-2 text-[13px] font-medium text-ink-3">
        <span
          className="grid size-7 place-items-center rounded-lg"
          style={warn ? { background: "color-mix(in oklab, var(--warning) 18%, transparent)", color: "var(--warning-ink)" } : { background: "var(--accent-soft)", color: "var(--accent)" }}
        >
          {icon}
        </span>
        {label}
      </p>
      <p className="mt-3 text-[30px] leading-none font-semibold text-ink">
        <AnimatedNumber value={value} />
      </p>
      <p className="mt-1.5 text-[12.5px] text-ink-3">{sub}</p>
    </motion.div>
  );
}

function ManualCard({ r, onOpen }: { r: JobRow; onOpen: () => void }) {
  const href = safeHref(openUrl(r));
  const cmd = `uv run couchpilot mark ${r.id} applied --force --note "applied by hand"`;
  return (
    <li className="rounded-xl border border-line bg-elev p-2.5">
      <button onClick={onOpen} className="block w-full text-left">
        <p className="truncate text-[13px] font-medium text-ink">{r.company}</p>
        <p className="truncate text-[12px] text-ink-2">{r.title}</p>
        {r.state_reason && <p className="mt-1 line-clamp-2 text-[12px] text-ink-3">{r.state_reason}</p>}
      </button>
      <div className="mt-2 flex items-center gap-1">
        {href && (
          <a href={href} target="_blank" rel="noreferrer noopener" className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[12px] font-medium text-accent hover:bg-accent-soft">
            Open <ArrowUpRight className="size-3" />
          </a>
        )}
        {r.state !== "needs_input" && (
          <span className="ml-auto inline-flex items-center gap-1 text-[11.5px] text-ink-3" title={cmd}>
            <CircleCheckBig className="size-3" /> Done?
            <Copy text={cmd} label="Copy mark cmd" />
          </span>
        )}
      </div>
    </li>
  );
}
