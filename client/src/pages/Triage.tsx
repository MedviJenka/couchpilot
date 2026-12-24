import { ArrowLeft, ArrowRight, ArrowUp, Inbox, Layers, List, MapPin, PartyPopper, RotateCcw, Route as RouteIcon, ThumbsUp, X } from "lucide-react";
import { AnimatePresence, motion, useMotionValue, useTransform, type PanInfo, type Variants } from "motion/react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { PageHeader } from "../components/Shell";
import { Badge, Button, EmptyState, FamilyChip, FitPill, FitRing, Kbd, Segmented } from "../components/ui";
import { useStore } from "../data/store";
import { companyCaps } from "../lib/analytics";
import { cn, relTime, truncate } from "../lib/format";
import { familiesIn, familyMeta, route, where } from "../lib/meta";
import { useJobDrawer } from "../lib/nav";
import { toast } from "../lib/toast";
import type { JobRow } from "../lib/types";

type Mode = "deck" | "list";
type Sort = "fit" | "newest";

export default function Triage() {
  const { rows, thresholds, decide, source, companyCap } = useStore();
  const drawer = useJobDrawer();
  const [mode, setMode] = useState<Mode>("deck");
  const [sort, setSort] = useState<Sort>("fit");
  const [minFit, setMinFit] = useState(thresholds.digestMin);
  const [family, setFamily] = useState<string>("");
  const [dir, setDir] = useState(1);
  const [history, setHistory] = useState<{ id: number; decision: "approve" | "reject" }[]>([]);

  const caps = useMemo(() => new Map(companyCaps(rows, companyCap).map((c) => [c.norm, c])), [rows, companyCap]);
  const families = useMemo(() => familiesIn(rows.map((r) => r.score?.role_family ?? r.role_family)), [rows]);
  const sentKeys = useMemo(() => new Set(rows.filter((r) => r.sentAt).map((r) => `${r.company_norm}|${r.title_norm}`)), [rows]);

  const queue = useMemo(
    () =>
      rows
        .filter((r) => r.state === "scored" && (r.fit ?? 0) >= minFit && (!family || (r.score?.role_family ?? r.role_family) === family))
        .sort((a, b) => (sort === "fit" ? (b.fit ?? 0) - (a.fit ?? 0) || b.prerank - a.prerank : b.first_seen.localeCompare(a.first_seen))),
    [rows, minFit, family, sort],
  );

  const blocked = useCallback(
    (r: JobRow): string | null => {
      const c = caps.get(r.company_norm);
      if (c && c.used + c.approved >= companyCap) return `${r.company} already has ${c.used + c.approved} approved/applied in 30 days (cap ${companyCap})`;
      if (sentKeys.has(`${r.company_norm}|${r.title_norm}`)) return "A CV already went out for this role";
      return null;
    },
    [caps, sentKeys, companyCap],
  );

  const act = useCallback(
    async (r: JobRow, decision: "approve" | "reject") => {
      if (decision === "approve") {
        const why = blocked(r);
        if (why) {
          toast({ tone: "warning", title: `Can't approve #${r.id}`, body: why });
          return false;
        }
      }
      setDir(decision === "approve" ? 1 : -1);
      const ok = await decide(r.id, decision, { silent: true });
      if (ok) setHistory((h) => [...h, { id: r.id, decision }]);
      return ok;
    },
    [decide, blocked],
  );

  const undo = useCallback(async () => {
    const last = history.at(-1);
    if (!last) return;
    const ok = await decide(last.id, "restore", { silent: true });
    if (ok) {
      setHistory((h) => h.slice(0, -1));
      toast({ title: `Undone · #${last.id}`, body: "Back in the queue" });
    }
  }, [history, decide]);

  const top = queue[0];
  useEffect(() => {
    if (mode !== "deck") return;
    const onKey = (e: KeyboardEvent) => {
      // A held key auto-repeats: without this, holding ArrowRight approves job after job.
      if (e.repeat || drawer.openId !== null || e.target instanceof HTMLInputElement || e.metaKey || e.ctrlKey) return;
      if (e.key === "ArrowRight" && top) void act(top, "approve");
      else if (e.key === "ArrowLeft" && top) void act(top, "reject");
      else if ((e.key === "ArrowUp" || e.key === " ") && top) {
        e.preventDefault();
        drawer.open(top.id);
      } else if (e.key.toLowerCase() === "z") void undo();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [mode, top, act, undo, drawer]);

  const approvedN = history.filter((h) => h.decision === "approve").length;
  const skippedN = history.length - approvedN;

  return (
    <>
      <PageHeader
        eyebrow="Triage"
        title="Your call, from the couch"
        subtitle={
          <>
            Swipe right to approve (then <code className="rounded bg-elev-2 px-1 text-[12.5px]">/cpilot:apply</code> submits it), left to skip. Nothing is sent from here.
            {source === "demo" && " Demo mode: decisions are not saved."}
          </>
        }
        actions={
          <Segmented<Mode>
            label="View"
            size="md"
            value={mode}
            onChange={setMode}
            options={[
              { value: "deck", label: <><Layers className="size-4" /> Deck</> },
              { value: "list", label: <><List className="size-4" /> List</> },
            ]}
          />
        }
      />

      <div className="card mb-5 flex flex-wrap items-center gap-x-5 gap-y-3 px-4 py-3">
        <label className="flex items-center gap-3 text-[13px] text-ink-2">
          Min fit
          <input type="range" min={0} max={100} step={5} value={minFit} onChange={(e) => setMinFit(Number(e.target.value))} className="w-32 accent-[var(--accent)]" aria-label="Minimum fit" />
          <span className="tnum w-7 font-semibold text-ink">{minFit}</span>
        </label>
        <div className="flex flex-wrap items-center gap-1.5">
          <FilterChip active={!family} onClick={() => setFamily("")}>
            All families
          </FilterChip>
          {families.map((f) => (
            <FilterChip key={f.key} active={family === f.key} onClick={() => setFamily(family === f.key ? "" : f.key)}>
              <span className="size-2 rounded-full" style={{ background: `var(--series-${f.slot})` }} />
              {f.short}
            </FilterChip>
          ))}
        </div>
        <span className="ml-auto flex items-center gap-3">
          <Segmented<Sort> label="Sort" value={sort} onChange={setSort} options={[{ value: "fit", label: "Best fit" }, { value: "newest", label: "Newest" }]} />
          <span className="tnum text-[13px] text-ink-3">{queue.length} in queue</span>
        </span>
      </div>

      {mode === "deck" ? (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-[1fr_300px]">
          <Deck queue={queue} dir={dir} onDecide={act} onOpen={drawer.open} blocked={blocked} />
          <aside className="space-y-4">
            <div className="card p-5">
              <p className="text-[12px] font-semibold tracking-wide text-ink-3 uppercase">This session</p>
              <div className="mt-3 grid grid-cols-2 gap-3">
                <div>
                  <p className="tnum text-[28px] font-semibold text-good-ink">{approvedN}</p>
                  <p className="text-[12.5px] text-ink-3">approved</p>
                </div>
                <div>
                  <p className="tnum text-[28px] font-semibold text-ink-2">{skippedN}</p>
                  <p className="text-[12.5px] text-ink-3">skipped</p>
                </div>
              </div>
              <Button className="mt-4 w-full" size="sm" variant="secondary" icon={<RotateCcw className="size-4" />} disabled={!history.length} onClick={() => void undo()}>
                Undo last <Kbd>Z</Kbd>
              </Button>
            </div>
            <div className="card space-y-2.5 p-5 text-[13px] text-ink-2">
              <p className="text-[12px] font-semibold tracking-wide text-ink-3 uppercase">Keys</p>
              <p className="flex items-center justify-between">
                Approve <Kbd><ArrowRight className="size-3" /></Kbd>
              </p>
              <p className="flex items-center justify-between">
                Skip <Kbd><ArrowLeft className="size-3" /></Kbd>
              </p>
              <p className="flex items-center justify-between">
                Details <Kbd><ArrowUp className="size-3" /></Kbd>
              </p>
              <p className="flex items-center justify-between">
                Undo <Kbd>Z</Kbd>
              </p>
            </div>
            <div className="card p-5 text-[12.5px] leading-relaxed text-ink-3">
              Approval follows the same rules as <code className="text-ink-2">couchpilot approve</code>: at most {companyCap} per company in 30 days, never a role whose CV was already sent.
              Jobs at fit ≥ {thresholds.autoMin} are usually auto-approved before they reach you.
            </div>
          </aside>
        </div>
      ) : (
        <QueueList queue={queue} onDecide={act} onOpen={drawer.open} blocked={blocked} />
      )}
    </>
  );
}

function FilterChip({ active, onClick, children }: { active: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      onClick={onClick}
      aria-pressed={active}
      className={cn(
        "inline-flex h-7 items-center gap-1.5 rounded-full px-2.5 text-[12.5px] font-medium transition",
        active ? "bg-ink text-bg" : "bg-elev-2 text-ink-2 ring-1 ring-line hover:text-ink",
      )}
    >
      {children}
    </button>
  );
}

// ---- deck ----------------------------------------------------------------------------------------------------------------
function Deck({
  queue,
  dir,
  onDecide,
  onOpen,
  blocked,
}: {
  queue: JobRow[];
  dir: number;
  onDecide: (r: JobRow, d: "approve" | "reject") => Promise<boolean>;
  onOpen: (id: number) => void;
  blocked: (r: JobRow) => string | null;
}) {
  const visible = queue.slice(0, 3);
  if (!queue.length) {
    return (
      <div className="card grid min-h-[480px] place-items-center">
        <EmptyState
          icon={<PartyPopper className="size-5" />}
          title="Queue clear"
          body="No scored matches above your filter are waiting. New ones show up here as the daily scan scores them."
        />
      </div>
    );
  }
  return (
    <div className="relative min-h-[520px]">
      <div className="relative mx-auto h-[480px] w-full max-w-[620px]">
        <AnimatePresence custom={dir} initial={false}>
          {visible
            .map((r, i) => ({ r, i }))
            .reverse()
            .map(({ r, i }) => (
              <SwipeCard key={r.id} row={r} depth={i} onDecide={onDecide} onOpen={onOpen} blockedReason={i === 0 ? blocked(r) : null} />
            ))}
        </AnimatePresence>
      </div>
      <div className="mt-5 flex items-center justify-center gap-4">
        <RoundAction label="Skip" tone="skip" onClick={() => queue[0] && void onDecide(queue[0], "reject")}>
          <X className="size-6" />
        </RoundAction>
        <RoundAction label="Details" tone="info" small onClick={() => queue[0] && onOpen(queue[0].id)}>
          <ArrowUp className="size-5" />
        </RoundAction>
        <RoundAction label="Approve" tone="approve" onClick={() => queue[0] && void onDecide(queue[0], "approve")}>
          <ThumbsUp className="size-6" />
        </RoundAction>
      </div>
    </div>
  );
}

function RoundAction({ label, tone, small, onClick, children }: { label: string; tone: "skip" | "approve" | "info"; small?: boolean; onClick: () => void; children: React.ReactNode }) {
  const style =
    tone === "approve"
      ? { color: "var(--good)", boxShadow: "0 10px 30px -12px var(--good), inset 0 0 0 1.5px color-mix(in oklab, var(--good) 45%, transparent)" }
      : tone === "skip"
        ? { color: "var(--critical-ink)", boxShadow: "0 10px 30px -14px var(--critical), inset 0 0 0 1.5px color-mix(in oklab, var(--critical) 40%, transparent)" }
        : { color: "var(--ink-2)", boxShadow: "inset 0 0 0 1.5px var(--line-strong)" };
  return (
    <motion.button
      whileHover={{ scale: 1.08 }}
      whileTap={{ scale: 0.92 }}
      aria-label={label}
      title={label}
      onClick={onClick}
      className={cn("grid place-items-center rounded-full bg-elev", small ? "size-12" : "size-16")}
      style={style}
    >
      {children}
    </motion.button>
  );
}

const SWIPE = 130;
const cardVariants: Variants = {
  exit: (d: number) => ({ x: d * 700, rotate: d * 22, opacity: 0, transition: { duration: 0.38, ease: [0.4, 0, 0.2, 1] } }),
};

function SwipeCard({
  row,
  depth,
  onDecide,
  onOpen,
  blockedReason,
}: {
  row: JobRow;
  depth: number;
  onDecide: (r: JobRow, d: "approve" | "reject") => Promise<boolean>;
  onOpen: (id: number) => void;
  blockedReason: string | null;
}) {
  const { thresholds } = useStore();
  const x = useMotionValue(0);
  const rotate = useTransform(x, [-300, 0, 300], [-14, 0, 14]);
  const approveO = useTransform(x, [20, SWIPE], [0, 1]);
  const skipO = useTransform(x, [-SWIPE, -20], [1, 0]);
  const glow = useTransform(x, [-SWIPE, 0, SWIPE], [
    "0 30px 60px -30px color-mix(in oklab, var(--critical) 70%, transparent)",
    "0 30px 60px -34px rgba(0,0,0,0.55)",
    "0 30px 60px -30px color-mix(in oklab, var(--good) 70%, transparent)",
  ]);
  const dragging = useRef(false);
  const isTop = depth === 0;
  const fam = familyMeta(row.score?.role_family ?? row.role_family);

  const onDragEnd = (_: unknown, info: PanInfo) => {
    window.setTimeout(() => (dragging.current = false), 0);
    const dx = info.offset.x + info.velocity.x * 0.15;
    if (dx > SWIPE) void onDecide(row, "approve");
    else if (dx < -SWIPE) void onDecide(row, "reject");
  };

  return (
    <motion.article
      className={cn("card absolute inset-0 flex cursor-grab flex-col overflow-hidden active:cursor-grabbing", !isTop && "pointer-events-none")}
      style={{ x: isTop ? x : 0, rotate: isTop ? rotate : 0, boxShadow: isTop ? glow : undefined, zIndex: 10 - depth }}
      initial={{ scale: 0.92, y: 40, opacity: 0 }}
      animate={{ scale: 1 - depth * 0.045, y: depth * 18, opacity: depth > 1 ? 0.55 : 1 }}
      variants={cardVariants}
      exit="exit"
      transition={{ type: "spring", stiffness: 300, damping: 30 }}
      drag={isTop ? "x" : false}
      dragSnapToOrigin
      dragElastic={0.9}
      onDragStart={() => (dragging.current = true)}
      onDragEnd={onDragEnd}
      aria-label={`${row.company}: ${row.title}, fit ${row.fit}`}
    >
      {/* stamps */}
      {isTop && (
        <>
          <motion.div style={{ opacity: approveO }} className="pointer-events-none absolute top-6 left-6 z-20 -rotate-12 rounded-xl border-[3px] px-3 py-1 text-[22px] font-black tracking-widest text-good-ink [border-color:var(--good)]">
            APPROVE
          </motion.div>
          <motion.div style={{ opacity: skipO }} className="pointer-events-none absolute top-6 right-6 z-20 rotate-12 rounded-xl border-[3px] px-3 py-1 text-[22px] font-black tracking-widest text-critical-ink [border-color:var(--critical)]">
            SKIP
          </motion.div>
        </>
      )}

      <div className="relative overflow-hidden px-6 pt-6 pb-5" style={{ background: `linear-gradient(135deg, color-mix(in oklab, ${fam.slot ? `var(--series-${fam.slot})` : "var(--ink-3)"} 22%, transparent), transparent 70%)` }}>
        <div className="flex items-start gap-4">
          <div className="min-w-0 flex-1">
            <div className="mb-2 flex flex-wrap items-center gap-2">
              <FamilyChip family={fam.key} />
              <span className="text-[12px] text-ink-3">#{row.id} · {relTime(row.first_seen)}</span>
            </div>
            <p className="text-[15px] font-medium text-ink-2">{row.company}</p>
            <h3 className="mt-0.5 text-[24px] leading-tight font-semibold tracking-tight text-ink">{row.title}</h3>
          </div>
          <FitRing fit={row.fit} t={thresholds} size={84} stroke={7} />
        </div>
        <div className="mt-4 flex flex-wrap gap-2">
          {where(row) && (
            <Badge tone="neutral">
              <MapPin className="size-3.5" />
              {where(row)}
            </Badge>
          )}
          <Badge tone={row.apply_type === "easy_apply" ? "serious" : "neutral"}>
            <RouteIcon className="size-3.5" />
            {route(row)}
          </Badge>
          {row.score && <Badge tone="brand">CV: {row.score.cv_variant}</Badge>}
          {row.score && !row.score.seniority_ok && <Badge tone="warning">Seniority gap</Badge>}
        </div>
      </div>

      <div className="flex flex-1 flex-col gap-4 overflow-hidden px-6 pb-6">
        {row.score?.why && (
          <div>
            <p className="mb-1 text-[11.5px] font-semibold tracking-wide text-ink-3 uppercase">Why it fits</p>
            <p className="text-[15px] leading-relaxed text-ink">{row.score.why}</p>
          </div>
        )}
        {row.gaps.length > 0 && (
          <div>
            <p className="mb-1.5 text-[11.5px] font-semibold tracking-wide text-ink-3 uppercase">Gaps</p>
            <div className="flex flex-wrap gap-1.5">
              {row.gaps.map((g) => (
                <Badge key={g} tone="neutral">
                  {g}
                </Badge>
              ))}
            </div>
          </div>
        )}
        {row.score?.cover_note && (
          <div className="min-h-0">
            <p className="mb-1 text-[11.5px] font-semibold tracking-wide text-ink-3 uppercase">Cover note</p>
            <p className="line-clamp-4 text-[13.5px] leading-relaxed text-ink-2">{row.score.cover_note}</p>
          </div>
        )}
        <div className="mt-auto flex items-center justify-between gap-3 pt-2">
          {blockedReason ? (
            <Badge tone="warning">{truncate(blockedReason, 60)}</Badge>
          ) : (
            <span className="text-[12px] text-ink-3">Drag, or use ← →</span>
          )}
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              if (!dragging.current) onOpen(row.id);
            }}
          >
            Details <ArrowUp className="size-3.5" />
          </Button>
        </div>
      </div>
    </motion.article>
  );
}

// ---- list mode ------------------------------------------------------------------------------------------------------------
function QueueList({
  queue,
  onDecide,
  onOpen,
  blocked,
}: {
  queue: JobRow[];
  onDecide: (r: JobRow, d: "approve" | "reject") => Promise<boolean>;
  onOpen: (id: number) => void;
  blocked: (r: JobRow) => string | null;
}) {
  const { thresholds, pending } = useStore();
  if (!queue.length) return <div className="card"><EmptyState icon={<Inbox className="size-5" />} title="Queue clear" body="Nothing above your filter is waiting." /></div>;
  return (
    <div className="card overflow-hidden">
      <ul className="divide-y divide-line">
        <AnimatePresence initial={false}>
          {queue.slice(0, 200).map((r) => {
            const why = blocked(r);
            return (
              <motion.li key={r.id} layout exit={{ opacity: 0, x: 40, height: 0 }} className="flex flex-wrap items-center gap-3 px-4 py-3 sm:flex-nowrap">
                <FitPill fit={r.fit} t={thresholds} />
                <button onClick={() => onOpen(r.id)} className="min-w-0 flex-1 text-left">
                  <p className="truncate text-[14px] font-medium text-ink">
                    {r.company} <span className="font-normal text-ink-3">·</span> {r.title}
                  </p>
                  <p className="truncate text-[12.5px] text-ink-3">
                    <FamilyChip family={r.score?.role_family ?? r.role_family} /> · {where(r) || "-"} · {route(r)}
                  </p>
                </button>
                <div className="flex shrink-0 items-center gap-1.5">
                  <Button size="sm" variant="ghost" icon={<X className="size-4" />} disabled={pending.has(r.id)} onClick={() => void onDecide(r, "reject")}>
                    Skip
                  </Button>
                  <Button size="sm" variant="good" icon={<ThumbsUp className="size-4" />} disabled={!!why || pending.has(r.id)} title={why ?? undefined} onClick={() => void onDecide(r, "approve")}>
                    Approve
                  </Button>
                </div>
              </motion.li>
            );
          })}
        </AnimatePresence>
      </ul>
      {queue.length > 200 && <p className="border-t border-line px-4 py-2 text-[12.5px] text-ink-3">Showing the top 200 of {queue.length}. Raise the min fit to narrow it.</p>}
    </div>
  );
}
