import { ArrowDown, ArrowUp, ChevronLeft, ChevronRight, Search, X } from "lucide-react";
import { motion } from "motion/react";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useSearchParams } from "react-router";
import { PageHeader } from "../components/Shell";
import { Button, EmptyState, FamilyChip, FitPill, Input, Segmented, StateBadge } from "../components/ui";
import { useStore } from "../data/store";
import { stateCounts } from "../lib/analytics";
import { cn, fmtDay, fmtNum, relTime } from "../lib/format";
import { familiesIn, route, STATE_ORDER, STATES, where } from "../lib/meta";
import { useJobDrawer } from "../lib/nav";
import type { JobRow, JobState } from "../lib/types";

type SortKey = "fit" | "first_seen" | "company" | "updated_at";
const PAGE = 50;

export default function Jobs() {
  const { rows, thresholds, fresh, source, mode } = useStore();
  const drawer = useJobDrawer();
  const [params, setParams] = useSearchParams();
  const q = params.get("q") ?? "";
  const family = params.get("family") ?? "";
  const statesParam = params.get("states");
  const states = useMemo(() => new Set((statesParam ? statesParam.split(",") : []) as JobState[]), [statesParam]);
  const hideFiltered = params.get("all") !== "1";
  const [sort, setSort] = useState<{ key: SortKey; desc: boolean }>({ key: "fit", desc: true });
  const [page, setPage] = useState(0);
  const [qDraft, setQDraft] = useState(q);
  useEffect(() => {
    setQDraft(q);
  }, [q]);

  const update = (patch: Record<string, string | null>) =>
    setParams(
      (p) => {
        const n = new URLSearchParams(p);
        for (const [k, v] of Object.entries(patch)) {
          if (v === null || v === "") n.delete(k);
          else n.set(k, v);
        }
        return n;
      },
      { replace: true },
    );

  useEffect(() => {
    const t = window.setTimeout(() => qDraft !== q && update({ q: qDraft || null }), 220);
    return () => window.clearTimeout(t);
  }, [qDraft]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    setPage(0);
  }, [q, family, statesParam, hideFiltered, sort]);

  const counts = useMemo(() => stateCounts(rows), [rows]);
  const families = useMemo(() => familiesIn(rows.map((r) => r.score?.role_family ?? r.role_family)), [rows]);

  const filtered = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const idQ = needle.replace(/^#/, "");
    const list = rows.filter((r) => {
      if (states.size ? !states.has(r.state) : hideFiltered && r.state === "filtered_out") return false;
      if (family && (r.score?.role_family ?? r.role_family) !== family) return false;
      if (needle && !(`${r.company} ${r.title} ${r.city ?? ""}`.toLowerCase().includes(needle) || (/^\d+$/.test(idQ) && String(r.id) === idQ))) return false;
      return true;
    });
    const dir = sort.desc ? -1 : 1;
    return list.sort((a, b) => {
      let c = 0;
      if (sort.key === "fit") c = (a.fit ?? -1) - (b.fit ?? -1);
      else if (sort.key === "company") c = a.company.localeCompare(b.company);
      else c = a[sort.key].localeCompare(b[sort.key]);
      return c * dir || b.id - a.id;
    });
  }, [rows, q, family, states, hideFiltered, sort]);

  const pages = Math.max(1, Math.ceil(filtered.length / PAGE));
  const slice = filtered.slice(page * PAGE, page * PAGE + PAGE);

  const toggleState = (s: JobState) => {
    const n = new Set(states);
    if (n.has(s)) n.delete(s);
    else n.add(s);
    update({ states: n.size ? [...n].join(",") : null });
  };

  return (
    <>
      <PageHeader eyebrow="Jobs" title="Every posting, one table" subtitle={`${fmtNum(rows.length)} jobs ${source === "demo" ? "in the demo dataset" : mode === "local" ? "in the local database" : "in Supabase"}. Click a row for the full picture.`} />

      <div className="card mb-4 space-y-3 p-4">
        <div className="flex flex-wrap items-center gap-3">
          <Input
            className="w-full max-w-md"
            icon={<Search className="size-4" />}
            placeholder="Company, title, city or #id"
            value={qDraft}
            onChange={(e) => setQDraft(e.target.value)}
            aria-label="Search jobs"
          />
          <select
            value={family}
            onChange={(e) => update({ family: e.target.value || null })}
            className="h-9 rounded-xl border border-line bg-elev-2 px-3 text-sm text-ink outline-none focus:border-accent"
            aria-label="Role family"
          >
            <option value="">All families</option>
            {families.map((f) => (
              <option key={f.key} value={f.key}>
                {f.label}
              </option>
            ))}
          </select>
          <Segmented<"active" | "all">
            label="Include filtered out"
            value={hideFiltered ? "active" : "all"}
            onChange={(v) => update({ all: v === "all" ? "1" : null })}
            options={[
              { value: "active", label: "Hide filtered" },
              { value: "all", label: "Include filtered" },
            ]}
          />
          {(q || family || states.size > 0) && (
            <Button size="sm" variant="ghost" icon={<X className="size-4" />} onClick={() => update({ q: null, family: null, states: null })}>
              Clear
            </Button>
          )}
          <span className="tnum ml-auto text-[13px] text-ink-3">{fmtNum(filtered.length)} shown</span>
        </div>
        <div className="flex flex-wrap gap-1.5">
          {STATE_ORDER.filter((s) => counts.get(s)).map((s) => {
            const active = states.has(s);
            const Icon = STATES[s].icon;
            return (
              <button
                key={s}
                onClick={() => toggleState(s)}
                aria-pressed={active}
                className={cn(
                  "inline-flex h-7 items-center gap-1.5 rounded-full px-2.5 text-[12.5px] font-medium transition",
                  active ? "bg-ink text-bg" : "bg-elev-2 text-ink-2 ring-1 ring-line hover:text-ink",
                )}
              >
                <Icon className="size-3.5" />
                {STATES[s].label}
                <span className={cn("tnum", active ? "opacity-70" : "text-ink-3")}>{fmtNum(counts.get(s) ?? 0)}</span>
              </button>
            );
          })}
        </div>
      </div>

      <div className="card overflow-hidden">
        {slice.length === 0 ? (
          <EmptyState icon={<Search className="size-5" />} title="No jobs match" body="Loosen the filters or search for something else." />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[920px] text-[13.5px]">
              <thead>
                <tr className="border-b border-line text-left text-[12px] text-ink-3">
                  <Th>#</Th>
                  <Th sortKey="company" sort={sort} onSort={setSort}>
                    Company · title
                  </Th>
                  <Th>State</Th>
                  <Th sortKey="fit" sort={sort} onSort={setSort}>
                    Fit
                  </Th>
                  <Th>Family</Th>
                  <Th>Where · route</Th>
                  <Th sortKey="first_seen" sort={sort} onSort={setSort}>
                    First seen
                  </Th>
                  <Th sortKey="updated_at" sort={sort} onSort={setSort}>
                    Updated
                  </Th>
                </tr>
              </thead>
              <tbody>
                {slice.map((r, i) => (
                  <Row key={r.id} r={r} i={i} isFresh={fresh.has(r.id)} onOpen={() => drawer.open(r.id)} fitNode={<FitPill fit={r.fit} t={thresholds} />} />
                ))}
              </tbody>
            </table>
          </div>
        )}
        {pages > 1 && (
          <div className="flex items-center justify-between border-t border-line px-4 py-2.5 text-[13px] text-ink-3">
            <span className="tnum">
              {page * PAGE + 1}–{Math.min(filtered.length, (page + 1) * PAGE)} of {fmtNum(filtered.length)}
            </span>
            <span className="flex items-center gap-1">
              <Button size="sm" variant="ghost" disabled={page === 0} onClick={() => setPage((p) => p - 1)} icon={<ChevronLeft className="size-4" />}>
                Prev
              </Button>
              <span className="tnum px-2">
                {page + 1} / {pages}
              </span>
              <Button size="sm" variant="ghost" disabled={page >= pages - 1} onClick={() => setPage((p) => p + 1)}>
                Next <ChevronRight className="size-4" />
              </Button>
            </span>
          </div>
        )}
      </div>
    </>
  );
}

function Th({
  children,
  sortKey,
  sort,
  onSort,
}: {
  children: ReactNode;
  sortKey?: SortKey;
  sort?: { key: SortKey; desc: boolean };
  onSort?: (s: { key: SortKey; desc: boolean }) => void;
}) {
  if (!sortKey || !sort || !onSort) return <th className="px-4 py-2.5 font-medium">{children}</th>;
  const active = sort.key === sortKey;
  return (
    <th className="px-4 py-2.5 font-medium" aria-sort={active ? (sort.desc ? "descending" : "ascending") : "none"}>
      <button className={cn("inline-flex items-center gap-1 hover:text-ink", active && "text-ink")} onClick={() => onSort({ key: sortKey, desc: active ? !sort.desc : true })}>
        {children}
        {active && (sort.desc ? <ArrowDown className="size-3.5" /> : <ArrowUp className="size-3.5" />)}
      </button>
    </th>
  );
}

function Row({ r, i, isFresh, onOpen, fitNode }: { r: JobRow; i: number; isFresh: boolean; onOpen: () => void; fitNode: ReactNode }) {
  return (
    <motion.tr
      initial={{ opacity: 0, y: 4 }}
      animate={{ opacity: 1, y: 0, backgroundColor: isFresh ? "var(--accent-soft)" : "rgba(0,0,0,0)" }}
      transition={{ duration: 0.25, delay: Math.min(i, 20) * 0.012 }}
      onClick={onOpen}
      onKeyDown={(e) => e.key === "Enter" && onOpen()}
      tabIndex={0}
      className="cursor-pointer border-b border-line last:border-0 hover:bg-elev-2/60 focus:bg-elev-2/60 focus:outline-none"
    >
      <td className="tnum px-4 py-2.5 text-[12.5px] text-ink-3">{r.id}</td>
      <td className="max-w-[360px] px-4 py-2.5">
        <p className="truncate font-medium text-ink">{r.company}</p>
        <p className="truncate text-[12.5px] text-ink-3">{r.title}</p>
      </td>
      <td className="px-4 py-2.5">
        <StateBadge state={r.state} short />
      </td>
      <td className="px-4 py-2.5">{fitNode}</td>
      <td className="px-4 py-2.5">
        <FamilyChip family={r.score?.role_family ?? r.role_family} />
      </td>
      <td className="max-w-[220px] px-4 py-2.5">
        <p className="truncate text-ink-2">{where(r) || "-"}</p>
        <p className="truncate text-[12px] text-ink-3">{route(r)}</p>
      </td>
      <td className="px-4 py-2.5 whitespace-nowrap text-ink-2" title={r.first_seen}>
        {fmtDay(r.first_seen)}
      </td>
      <td className="px-4 py-2.5 whitespace-nowrap text-ink-3" title={r.updated_at}>
        {relTime(r.updated_at)}
      </td>
    </motion.tr>
  );
}
