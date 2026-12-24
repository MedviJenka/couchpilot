import {
  ArrowUpRight,
  Bot,
  Briefcase,
  Building,
  CalendarDays,
  ChevronDown,
  FileText,
  Gauge,
  MapPin,
  RotateCcw,
  Route as RouteIcon,
  SquareStop,
  ThumbsUp,
  TriangleExclamationPoint,
  X,
} from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { lazy, Suspense, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Link } from "react-router";
import { useStore } from "../data/store";
import { ANALYSES, loadClaude, modelLabel, type AnalysisKind } from "../lib/models";
import { companyCaps } from "../lib/analytics";
import { cn, fmtDateTime, fmtDay, relTime } from "../lib/format";
import { canApprove, canReject, canRestore, familyMeta, route, safeHref, STATES, where, ZONE_LABEL, fitZone } from "../lib/meta";
import { useJobDrawer } from "../lib/nav";
import { usePrefs, useClaudeKey } from "../lib/prefs";
import type { JobRow, JobState } from "../lib/types";
import { Badge, Button, Copy, FamilyChip, FitRing, IconButton, Skeleton, StateBadge } from "./ui";

const Markdown = lazy(() => import("./Markdown").then((m) => ({ default: m.Markdown })));

export function JobDrawer() {
  const { openId, close } = useJobDrawer();
  const { byId } = useStore();
  const row = openId !== null ? byId.get(openId) : undefined;

  useEffect(() => {
    if (openId === null) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && close();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [openId, close]);

  return (
    <AnimatePresence>
      {openId !== null && (
        <>
          <motion.div
            className="fixed inset-0 z-[60] bg-black/40 backdrop-blur-[1px]"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={close}
          />
          <motion.aside
            role="dialog"
            aria-label={row ? `${row.company}: ${row.title}` : "Job"}
            className="fixed inset-y-0 right-0 z-[61] flex w-full max-w-[640px] flex-col border-l border-line-strong bg-elev shadow-2xl"
            initial={{ x: "100%" }}
            animate={{ x: 0 }}
            exit={{ x: "100%" }}
            transition={{ type: "spring", stiffness: 360, damping: 38 }}
          >
            {row ? <DrawerBody key={row.id} row={row} onClose={close} /> : <Missing id={openId} onClose={close} />}
          </motion.aside>
        </>
      )}
    </AnimatePresence>
  );
}

function Missing({ id, onClose }: { id: number; onClose: () => void }) {
  return (
    <div className="flex h-full flex-col">
      <div className="flex justify-end p-4">
        <IconButton label="Close" onClick={onClose}>
          <X className="size-5" />
        </IconButton>
      </div>
      <div className="flex flex-1 flex-col items-center justify-center gap-2 px-8 text-center">
        <p className="text-lg font-semibold text-ink">Job #{id} is not loaded</p>
        <p className="text-sm text-ink-3">It may not exist, or the data is still syncing.</p>
      </div>
    </div>
  );
}

function DrawerBody({ row, onClose }: { row: JobRow; onClose: () => void }) {
  const { decide, pending, thresholds, rows, data, source, companyCap } = useStore();
  const fam = familyMeta(row.score?.role_family ?? row.role_family);
  const listing = safeHref(row.url);
  const apply = safeHref(row.apply_url);
  const busy = pending.has(row.id);

  const cap = useMemo(() => companyCaps(rows, companyCap).find((c) => c.norm === row.company_norm), [rows, companyCap, row.company_norm]);
  const capFull = !!cap && cap.used + cap.approved >= companyCap && row.state !== "approved";
  const sentSimilar = useMemo(
    () => rows.find((r) => r.id !== row.id && r.sentAt && r.company_norm === row.company_norm && r.title_norm === row.title_norm),
    [rows, row],
  );
  const timeline = useMemo(() => {
    const evs = (data?.events ?? []).filter((e) => e.job_id === row.id).map((e) => ({ at: e.ts, label: e.event, detail: e.detail }));
    evs.push({ at: row.first_seen, label: "discovered", detail: `${row.source} · ${row.ats}` });
    return evs.sort((a, b) => b.at.localeCompare(a.at));
  }, [data, row]);

  return (
    <>
      <div className="flex items-start gap-4 border-b border-line p-5">
        <FitRing fit={row.fit} t={thresholds} size={72} />
        <div className="min-w-0 flex-1">
          <div className="mb-1 flex flex-wrap items-center gap-2">
            <span className="tnum text-[12.5px] font-medium text-ink-3">#{row.id}</span>
            <StateBadge state={row.state} />
            {row.fit !== null && <Badge tone="neutral">{ZONE_LABEL[fitZone(row.fit, thresholds)]}</Badge>}
          </div>
          <h2 className="text-[19px] leading-snug font-semibold tracking-tight text-ink">{row.title}</h2>
          <p className="mt-0.5 flex items-center gap-1.5 text-[14px] text-ink-2">
            <Building className="size-4 text-ink-3" />
            <Link to={`/jobs?q=${encodeURIComponent(row.company)}`} onClick={onClose} className="hover:text-accent hover:underline">
              {row.company}
            </Link>
          </p>
        </div>
        <IconButton label="Close" onClick={onClose}>
          <X className="size-5" />
        </IconButton>
      </div>

      <div className="flex flex-wrap items-center gap-2 border-b border-line px-5 py-3">
        {canApprove(row) && (
          <Button
            variant="good"
            size="sm"
            icon={<ThumbsUp className="size-4" />}
            loading={busy}
            disabled={capFull || !!sentSimilar}
            title={capFull ? `${row.company} already has 2 approved/applied in 30 days` : sentSimilar ? "CV already sent for this role" : "Allow /cpilot:apply to submit it"}
            onClick={() => void decide(row.id, "approve")}
          >
            Approve
          </Button>
        )}
        {canReject(row) && (
          <Button size="sm" variant="secondary" icon={<X className="size-4" />} disabled={busy} onClick={() => void decide(row.id, "reject")}>
            Skip
          </Button>
        )}
        {canRestore(row) && (
          <Button size="sm" variant="ghost" icon={<RotateCcw className="size-4" />} disabled={busy} onClick={() => void decide(row.id, "restore")}>
            Back to digest
          </Button>
        )}
        <span className="flex-1" />
        {listing && (
          <a href={listing} target="_blank" rel="noreferrer noopener" className="inline-flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-[13px] font-medium text-ink-2 hover:bg-elev-2 hover:text-ink">
            Listing <ArrowUpRight className="size-3.5" />
          </a>
        )}
        {apply && apply !== listing && (
          <a href={apply} target="_blank" rel="noreferrer noopener" className="inline-flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-[13px] font-medium text-ink-2 hover:bg-elev-2 hover:text-ink">
            Apply page <ArrowUpRight className="size-3.5" />
          </a>
        )}
      </div>

      <div className="flex-1 space-y-6 overflow-y-auto p-5">
        {(row.apply_type === "easy_apply" || capFull || sentSimilar || row.state === "needs_input" || row.state === "needs_manual") && (
          <div className="space-y-2">
            {row.apply_type === "easy_apply" && (
              <Notice tone="serious">LinkedIn Easy Apply: Couchpilot never automates it. If you approve, /cpilot:apply marks it for you to apply by hand.</Notice>
            )}
            {capFull && (
              <Notice tone="warning">
                {row.company} already has {cap!.used} sent{cap!.approved ? ` + ${cap!.approved} approved` : ""} in the last 30 days (cap 2)
                {cap!.freesOn ? `. A slot frees on ${fmtDay(cap!.freesOn)}.` : "."}
              </Notice>
            )}
            {sentSimilar && (
              <Notice tone="warning">
                A CV already went to {sentSimilar.company} for “{sentSimilar.title}” (#{sentSimilar.id}, {fmtDay(sentSimilar.sentAt)}).
              </Notice>
            )}
            {(row.state === "needs_input" || row.state === "needs_manual") && row.state_reason && (
              <Notice tone="warning">
                {row.state === "needs_input" ? "Unanswered question: " : "Why manual: "}
                {row.state_reason}
              </Notice>
            )}
          </div>
        )}

        <dl className="grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-3">
          <Fact icon={<MapPin className="size-3.5" />} label="Where" value={where(row) || "-"} />
          <Fact icon={<Briefcase className="size-3.5" />} label="Family" value={<FamilyChip family={fam.key} short={false} />} />
          <Fact icon={<FileText className="size-3.5" />} label="CV" value={row.score?.cv_variant ?? "-"} />
          <Fact icon={<RouteIcon className="size-3.5" />} label="Route" value={route(row)} />
          <Fact icon={<Gauge className="size-3.5" />} label="Level" value={`${row.level ?? "-"}${row.score ? (row.score.seniority_ok ? " · fits" : " · seniority gap") : ""}`} />
          <Fact icon={<CalendarDays className="size-3.5" />} label="First seen" value={`${fmtDay(row.first_seen)} · ${relTime(row.first_seen)}`} />
        </dl>

        {row.score && (
          <section className="space-y-4">
            {row.score.why && (
              <Block title="Why this fits">
                <p className="text-[14px] leading-relaxed text-ink">{row.score.why}</p>
              </Block>
            )}
            {(row.gaps.length > 0 || row.score.location_note) && (
              <div className="grid gap-4 sm:grid-cols-2">
                {row.gaps.length > 0 && (
                  <Block title="Must-have gaps">
                    <div className="flex flex-wrap gap-1.5">
                      {row.gaps.map((g) => (
                        <Badge key={g} tone="neutral">
                          {g}
                        </Badge>
                      ))}
                    </div>
                  </Block>
                )}
                {row.score.location_note && (
                  <Block title="Location">
                    <p className="text-[14px] text-ink-2">{row.score.location_note}</p>
                  </Block>
                )}
              </div>
            )}
            {row.score.cover_note && (
              <Block title="Cover note" action={<Copy text={row.score.cover_note} />}>
                <p className="rounded-xl border border-line bg-elev-2/60 p-3.5 text-[13.5px] leading-relaxed whitespace-pre-wrap text-ink-2">{row.score.cover_note}</p>
              </Block>
            )}
          </section>
        )}

        <AiPanel row={row} />
        <Description id={row.id} />

        <Block title="Timeline">
          <ol className="relative space-y-3 border-l border-line pl-4">
            {timeline.slice(0, 14).map((t, i) => {
              const st = t.label.startsWith("state:") ? (t.label.slice(6) as JobState) : null;
              return (
                <li key={i} className="relative">
                  <span className="absolute -left-[21px] top-1.5 size-2.5 rounded-full border-2 border-elev bg-line-strong" />
                  <div className="flex flex-wrap items-center gap-2 text-[13px]">
                    {st && STATES[st] ? <StateBadge state={st} short /> : <span className="font-medium text-ink-2">{EVENT_LABEL[t.label] ?? t.label}</span>}
                    <span className="text-ink-3">{fmtDateTime(t.at)}</span>
                  </div>
                  {t.detail && <p className="mt-0.5 text-[12.5px] text-ink-3">{t.detail}</p>}
                </li>
              );
            })}
          </ol>
        </Block>
        {source === "demo" && <p className="text-center text-[12px] text-ink-3">Demo data: this job is fictional.</p>}
      </div>
    </>
  );
}

const EVENT_LABEL: Record<string, string> = { auto_approved: "Auto-approved", discovered: "Discovered", excluded: "Excluded", discover: "Discovery run" };

function Notice({ tone, children }: { tone: "warning" | "serious"; children: ReactNode }) {
  const c = tone === "warning" ? "var(--warning)" : "var(--serious)";
  return (
    <div className="flex items-start gap-2.5 rounded-xl p-3 text-[13px] text-ink" style={{ background: `color-mix(in oklab, ${c} 12%, transparent)`, boxShadow: `inset 0 0 0 1px color-mix(in oklab, ${c} 35%, transparent)` }}>
      <TriangleExclamationPoint className="mt-0.5 size-4 shrink-0" style={{ color: c }} />
      <span>{children}</span>
    </div>
  );
}

function Fact({ icon, label, value }: { icon: ReactNode; label: string; value: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="mb-0.5 flex items-center gap-1 text-[11.5px] font-medium tracking-wide text-ink-3 uppercase">
        {icon}
        {label}
      </dt>
      <dd className="truncate text-[13.5px] text-ink">{value}</dd>
    </div>
  );
}

function Block({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) {
  return (
    <section>
      <div className="mb-2 flex items-center justify-between">
        <h3 className="text-[12px] font-semibold tracking-wide text-ink-3 uppercase">{title}</h3>
        {action}
      </div>
      {children}
    </section>
  );
}

function Description({ id }: { id: number }) {
  const { description } = useStore();
  const [open, setOpen] = useState(false);
  const [text, setText] = useState<string | null | undefined>(undefined);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    if (!open || text !== undefined) return;
    description(id)
      .then(setText)
      .catch((e: unknown) => setErr(e instanceof Error ? e.message : String(e)));
  }, [open, id, text, description]);
  return (
    <section className="rounded-2xl border border-line">
      <button onClick={() => setOpen((o) => !o)} className="flex w-full items-center justify-between px-4 py-3 text-left">
        <span className="text-[12px] font-semibold tracking-wide text-ink-3 uppercase">Posting text</span>
        <ChevronDown className={cn("size-4 text-ink-3 transition-transform", open && "rotate-180")} />
      </button>
      <AnimatePresence initial={false}>
        {open && (
          <motion.div initial={{ height: 0, opacity: 0 }} animate={{ height: "auto", opacity: 1 }} exit={{ height: 0, opacity: 0 }} className="overflow-hidden">
            <div className="max-h-[420px] overflow-y-auto border-t border-line px-4 py-3 text-[13px] leading-relaxed whitespace-pre-wrap text-ink-2">
              {err ? <span className="text-critical-ink">{err}</span> : text === undefined ? <Skeleton className="h-24" /> : text || "No description stored for this job."}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </section>
  );
}

function AiPanel({ row }: { row: JobRow }) {
  const prefs = usePrefs();
  const key = useClaudeKey();
  const { description, thresholds, companyCap } = useStore();
  const [kind, setKind] = useState<AnalysisKind | null>(null);
  const [out, setOut] = useState("");
  const [running, setRunning] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const abort = useRef<AbortController | null>(null);
  useEffect(() => () => abort.current?.abort(), []);

  const run = async (k: AnalysisKind) => {
    abort.current?.abort();
    const ctrl = new AbortController();
    abort.current = ctrl;
    setKind(k);
    setOut("");
    setErr(null);
    setRunning(true);
    let describe: ((e: unknown) => string) | null = null;
    try {
      const claude = await loadClaude();
      describe = claude.describeError;
      const desc = await description(row.id).catch(() => null);
      await claude.streamAnalysis({
        apiKey: key, model: prefs.claudeModel, effort: prefs.claudeEffort, displayName: prefs.displayName, thresholds, companyCap,
        kind: k, job: row, description: desc, signal: ctrl.signal, onText: (d) => setOut((o) => o + d),
      });
    } catch (e) {
      if (!ctrl.signal.aborted) setErr(describe ? describe(e) : e instanceof Error ? e.message : String(e));
    } finally {
      if (abort.current === ctrl) setRunning(false);
    }
  };

  return (
    <section className="relative overflow-hidden rounded-2xl border border-line p-4" style={{ background: "linear-gradient(135deg, var(--accent-soft), transparent 60%)" }}>
      <div className="mb-3 flex items-center gap-2">
        <span className="grid size-7 place-items-center rounded-lg bg-accent text-accent-ink">
          <Bot className="size-4" />
        </span>
        <h3 className="text-[14px] font-semibold text-ink">Ask Claude about this job</h3>
        <span className="ml-auto text-[12px] text-ink-3">{key ? modelLabel(prefs.claudeModel) : "No key"}</span>
      </div>
      {!key ? (
        <p className="text-[13px] text-ink-2">
          Add your own Claude API key in{" "}
          <Link to="/settings" className="font-medium text-accent hover:underline">
            Settings
          </Link>{" "}
          to get interview prep, a second opinion on the fit, and questions to ask. The key stays in this browser.
        </p>
      ) : (
        <>
          <div className="flex flex-wrap gap-2">
            {(Object.keys(ANALYSES) as AnalysisKind[]).map((k) => (
              <Button key={k} size="sm" variant={kind === k ? "primary" : "secondary"} disabled={running && kind !== k} onClick={() => void run(k)}>
                {ANALYSES[k].label}
              </Button>
            ))}
            {running && (
              <Button size="sm" variant="ghost" icon={<SquareStop className="size-4" />} onClick={() => abort.current?.abort()}>
                Stop
              </Button>
            )}
          </div>
          {(out || running || err) && (
            <div className="mt-3 rounded-xl border border-line bg-elev/80 p-3.5">
              {err ? (
                <p className="text-[13px] text-critical-ink">{err}</p>
              ) : out ? (
                <Suspense fallback={<p className="text-[14px] whitespace-pre-wrap text-ink">{out}</p>}>
                  <Markdown text={out} />
                </Suspense>
              ) : (
                <div className="space-y-2">
                  <Skeleton className="h-3 w-3/4" />
                  <Skeleton className="h-3 w-1/2" />
                  <Skeleton className="h-3 w-2/3" />
                </div>
              )}
              {running && out && <span className="ml-0.5 inline-block h-4 w-1.5 animate-pulse rounded-sm bg-accent align-middle" />}
            </div>
          )}
          <p className="mt-2 text-[11.5px] text-ink-3">Uses your key directly against api.anthropic.com. The posting text is sent as untrusted data.</p>
        </>
      )}
    </section>
  );
}
