import { forceCollide, forceLink, forceManyBody, forceSimulation, forceX, forceY, type Simulation, type SimulationLinkDatum, type SimulationNodeDatum } from "d3-force";
import { ArrowUpRight, Orbit } from "lucide-react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { Logo } from "../components/chrome";
import { PageHeader } from "../components/Shell";
import { Card, EmptyState, FitPill, Segmented, StateBadge } from "../components/ui";
import { useStore } from "../data/store";
import { cn } from "../lib/format";
import { FAMILIES, familiesIn, familyColor, familyMeta } from "../lib/meta";
import { useJobDrawer } from "../lib/nav";
import type { JobRow } from "../lib/types";

interface CompanyAgg {
  name: string;
  norm: string;
  jobs: JobRow[];
  best: number;
  families: Map<string, number>;
  topFamily: string;
  sent: number;
}

interface GNode extends SimulationNodeDatum {
  id: string;
  kind: "you" | "hub" | "company";
  label: string;
  r: number;
  family: string;
  company?: CompanyAgg;
}
interface GLink extends SimulationLinkDatum<GNode> {
  family: string;
  weight: number;
}

type Scope = "matches" | "strong" | "sent";

export default function Constellation() {
  const { rows, thresholds } = useStore();
  const [scope, setScope] = useState<Scope>("matches");
  const [focus, setFocus] = useState<string>("");
  const [hover, setHover] = useState<GNode | null>(null);
  const [pinned, setPinned] = useState<GNode | null>(null);
  const navigate = useNavigate();
  const legend = useMemo(() => familiesIn(rows.map((r) => r.score?.role_family ?? r.role_family)), [rows]);
  const drawer = useJobDrawer();

  const companies = useMemo(() => {
    const min = scope === "strong" ? thresholds.strongMin : thresholds.digestMin;
    const map = new Map<string, CompanyAgg>();
    for (const r of rows) {
      if (r.fit === null) continue;
      const keep = scope === "sent" ? !!r.sentAt : r.fit >= min && r.state !== "rejected" && r.state !== "closed";
      if (!keep) continue;
      const fam = r.score?.role_family ?? r.role_family ?? "";
      const c: CompanyAgg = map.get(r.company_norm) ?? { name: r.company, norm: r.company_norm, jobs: [], best: 0, families: new Map(), topFamily: fam, sent: 0 };
      c.jobs.push(r);
      c.families.set(fam, (c.families.get(fam) ?? 0) + 1);
      if (r.fit > c.best) {
        c.best = r.fit;
        c.topFamily = fam;
      }
      if (r.sentAt) c.sent++;
      map.set(r.company_norm, c);
    }
    return [...map.values()].sort((a, b) => b.jobs.length - a.jobs.length || b.best - a.best).slice(0, 140);
  }, [rows, scope, thresholds]);

  const active = pinned ?? hover;

  return (
    <>
      <PageHeader
        eyebrow="Constellation"
        title="Where the opportunities cluster"
        subtitle="Companies orbit the role families they are hiring for. Bigger means more matches, brighter means a better best fit, a green ring means a CV already went out. Drag anything."
        actions={
          <Segmented<Scope>
            label="Which jobs"
            size="md"
            value={scope}
            onChange={(v) => {
              setScope(v);
              setPinned(null);
            }}
            options={[
              { value: "matches", label: `Fit ≥ ${thresholds.digestMin}` },
              { value: "strong", label: `Strong ≥ ${thresholds.strongMin}` },
              { value: "sent", label: "CV sent" },
            ]}
          />
        }
      />
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-[1fr_340px]">
        <Card bodyClassName="p-0" className="overflow-hidden">
          {companies.length === 0 ? (
            <EmptyState icon={<Orbit className="size-5" />} title="Nothing to plot" body="No companies match this view yet." />
          ) : (
            <Graph
              companies={companies}
              focus={focus}
              activeId={active?.id ?? null}
              onHover={setHover}
              onPick={(n) => {
                if (n.kind === "hub") setFocus((f) => (f === n.family ? "" : n.family));
                else if (n.kind === "company") setPinned((p) => (p?.id === n.id ? null : n));
              }}
            />
          )}
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-line px-5 py-3">
            {legend.map((f) => (
              <button
                key={f.key}
                onClick={() => setFocus((x) => (x === f.key ? "" : f.key))}
                aria-pressed={focus === f.key}
                className={cn("inline-flex items-center gap-1.5 text-[12.5px] transition", focus && focus !== f.key ? "text-ink-3 opacity-60" : "text-ink-2 hover:text-ink")}
              >
                <span className="size-2.5 rounded-full" style={{ background: `var(--series-${f.slot})` }} />
                {f.short}
              </button>
            ))}
            <span className="ml-auto inline-flex items-center gap-1.5 text-[12px] text-ink-3">
              <span className="size-3 rounded-full" style={{ boxShadow: "inset 0 0 0 2px var(--good)" }} /> CV sent
            </span>
          </div>
        </Card>

        <Card title={active?.kind === "company" ? active.company!.name : "Details"} subtitle={active?.kind === "company" ? `${active.company!.jobs.length} job${active.company!.jobs.length === 1 ? "" : "s"} · best fit ${active.company!.best}` : "Hover or click a company"}>
          <AnimatePresence mode="wait">
            {active?.kind === "company" ? (
              <motion.div key={active.id} initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} className="space-y-3">
                <div className="flex flex-wrap gap-2">
                  {[...active.company!.families.entries()].map(([f, n]) => (
                    <span key={f} className="inline-flex items-center gap-1.5 rounded-full bg-elev-2 px-2 py-0.5 text-[12px] text-ink-2">
                      <span className="size-2 rounded-full" style={{ background: familyColor(f) }} />
                      {familyMeta(f).short} · {n}
                    </span>
                  ))}
                </div>
                <ul className="divide-y divide-line">
                  {active.company!.jobs
                    .slice()
                    .sort((a, b) => (b.fit ?? 0) - (a.fit ?? 0))
                    .slice(0, 8)
                    .map((j) => (
                      <li key={j.id}>
                        <button onClick={() => drawer.open(j.id)} className="flex w-full items-center gap-2 py-2 text-left">
                          <FitPill fit={j.fit} t={thresholds} />
                          <span className="min-w-0 flex-1 truncate text-[13px] text-ink">{j.title}</span>
                          <StateBadge state={j.state} short />
                        </button>
                      </li>
                    ))}
                </ul>
                <button onClick={() => navigate(`/jobs?q=${encodeURIComponent(active.company!.name)}&all=1`)} className="inline-flex items-center gap-1 text-[13px] font-medium text-accent hover:underline">
                  All jobs at {active.company!.name} <ArrowUpRight className="size-3.5" />
                </button>
              </motion.div>
            ) : (
              <motion.div key="empty" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="space-y-3 text-[13px] leading-relaxed text-ink-3">
                <p>
                  {companies.length} companies across {new Set(companies.flatMap((c) => [...c.families.keys()])).size} role families.
                </p>
                <p>Click a family hub to focus it. Click a company to pin its details here; click again to release.</p>
                <ul className="space-y-1.5">
                  {companies.slice(0, 6).map((c) => (
                    <li key={c.norm} className="flex items-center gap-2">
                      <span className="size-2 rounded-full" style={{ background: familyColor(c.topFamily) }} />
                      <span className="flex-1 truncate text-ink-2">{c.name}</span>
                      <span className="tnum text-ink-3">
                        {c.jobs.length} · {c.best}
                      </span>
                    </li>
                  ))}
                </ul>
              </motion.div>
            )}
          </AnimatePresence>
        </Card>
      </div>
    </>
  );
}

function Graph({
  companies,
  focus,
  activeId,
  onHover,
  onPick,
}: {
  companies: CompanyAgg[];
  focus: string;
  activeId: string | null;
  onHover: (n: GNode | null) => void;
  onPick: (n: GNode) => void;
}) {
  const wrap = useRef<HTMLDivElement>(null);
  const svg = useRef<SVGSVGElement>(null);
  const [size, setSize] = useState({ w: 900, h: 620 });
  const [, setFrame] = useState(0);
  const sim = useRef<Simulation<GNode, GLink> | null>(null);
  const graph = useRef<{ nodes: GNode[]; links: GLink[] }>({ nodes: [], links: [] });
  const reduce = useReducedMotion();
  const drag = useRef<{ node: GNode; moved: boolean } | null>(null);

  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => {
      const w = Math.max(320, e.contentRect.width);
      setSize({ w, h: Math.max(520, Math.min(760, w * 0.74)) });
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    const { w, h } = size;
    const usedFamilies = FAMILIES.map((f) => f.key).filter((k) => companies.some((c) => c.families.has(k)));
    const extra = [...new Set(companies.flatMap((c) => [...c.families.keys()]))].filter((k) => !usedFamilies.includes(k));
    const fams = [...usedFamilies, ...extra];
    const RX = w * 0.36;
    const RY = h * 0.36;
    const maxJobs = Math.max(1, ...companies.map((c) => c.jobs.length));

    const you: GNode = { id: "you", kind: "you", label: "You", r: 22, family: "", fx: 0, fy: 0 };
    const hubs: GNode[] = fams.map((f, i) => {
      const a = (i / fams.length) * Math.PI * 2 - Math.PI / 2;
      return { id: `hub:${f}`, kind: "hub", label: familyMeta(f).short, r: 15, family: f, fx: Math.cos(a) * RX, fy: Math.sin(a) * RY };
    });
    const prev = new Map(graph.current.nodes.map((n) => [n.id, n]));
    const comps: GNode[] = companies.map((c) => {
      const old = prev.get(`co:${c.norm}`);
      const hub = hubs.find((hb) => hb.family === c.topFamily);
      return {
        id: `co:${c.norm}`,
        kind: "company",
        label: c.name,
        r: 5 + Math.sqrt(c.jobs.length / maxJobs) * 13,
        family: c.topFamily,
        company: c,
        x: old?.x ?? (hub?.fx ?? 0) * 0.8 + (Math.random() - 0.5) * 60,
        y: old?.y ?? (hub?.fy ?? 0) * 0.8 + (Math.random() - 0.5) * 60,
      };
    });
    const links: GLink[] = [
      ...hubs.map((hb) => ({ source: "you", target: hb.id, family: hb.family, weight: 0 }) as unknown as GLink),
      ...comps.flatMap((n) =>
        [...n.company!.families.entries()].map(([f, cnt]) => ({ source: n.id, target: `hub:${f}`, family: f, weight: cnt }) as unknown as GLink),
      ),
    ];
    const nodes = [you, ...hubs, ...comps];
    graph.current = { nodes, links };

    sim.current?.stop();
    // Each company settles just inside the hub of its best-fitting family; links to its other families stay drawn
    // but pull only lightly, so clusters read as constellations instead of one central blob.
    const home = new Map(hubs.map((hb) => [hb.family, { x: hb.fx! * 0.66, y: hb.fy! * 0.66 }]));
    const s = forceSimulation<GNode, GLink>(nodes)
      .force(
        "link",
        forceLink<GNode, GLink>(links)
          .id((d) => d.id)
          .distance((l) => ((l.source as GNode).kind === "you" ? Math.hypot(RX, RY) : 70))
          .strength((l) => {
            const src = l.source as GNode;
            if (src.kind === "you") return 0;
            return l.family === src.family ? 0.05 : 0.012;
          }),
      )
      .force("charge", forceManyBody<GNode>().strength((d) => (d.kind === "company" ? -14 - d.r * 1.5 : -60)).distanceMax(220))
      .force("collide", forceCollide<GNode>().radius((d) => d.r + (d.kind === "company" ? 3 : 12)).iterations(3))
      .force("x", forceX<GNode>((d) => home.get(d.family)?.x ?? 0).strength((d) => (d.kind === "company" ? 0.09 : 0)))
      .force("y", forceY<GNode>((d) => home.get(d.family)?.y ?? 0).strength((d) => (d.kind === "company" ? 0.09 : 0)))
      .alpha(reduce ? 0.02 : 1)
      .alphaDecay(reduce ? 0.2 : 0.028);
    let raf = 0;
    s.on("tick", () => {
      if (!raf) raf = requestAnimationFrame(() => {
        raf = 0;
        setFrame((f) => f + 1);
      });
    });
    if (reduce) s.tick(300);
    sim.current = s;
    return () => {
      s.stop();
      cancelAnimationFrame(raf);
    };
  }, [companies, size, reduce]);

  const toLocal = (e: React.PointerEvent) => {
    const el = svg.current!;
    const pt = el.createSVGPoint();
    pt.x = e.clientX;
    pt.y = e.clientY;
    const m = el.getScreenCTM();
    const p = m ? pt.matrixTransform(m.inverse()) : pt;
    return { x: p.x, y: p.y };
  };

  const { nodes, links } = graph.current;
  const activeNode = nodes.find((n) => n.id === activeId);
  const linked = new Set<string>();
  if (activeNode) {
    linked.add(activeNode.id);
    for (const l of links) {
      const s = l.source as GNode;
      const t = l.target as GNode;
      if (s.id === activeNode.id) linked.add(t.id);
      if (t.id === activeNode.id) linked.add(s.id);
    }
  }
  // Label only the biggest companies; the rest show their name on hover.
  const labelled = new Set(
    nodes
      .filter((n) => n.kind === "company")
      .sort((a, b) => b.r - a.r)
      .slice(0, 10)
      .map((n) => n.id),
  );
  const dimmed = (n: GNode) => (focus && n.kind === "company" && !n.company!.families.has(focus)) || (focus && n.kind === "hub" && n.family !== focus) || (activeNode && !linked.has(n.id));

  return (
    <div ref={wrap} className="relative w-full select-none" style={{ height: size.h }}>
      <svg
        ref={svg}
        width={size.w}
        height={size.h}
        viewBox={`${-size.w / 2} ${-size.h / 2} ${size.w} ${size.h}`}
        className="block touch-none"
        role="img"
        aria-label="Graph of companies linked to the role families they hire for"
        onPointerMove={(e) => {
          const d = drag.current;
          if (!d) return;
          const p = toLocal(e);
          d.node.fx = p.x;
          d.node.fy = p.y;
          d.moved = true;
          sim.current?.alphaTarget(0.25).restart();
        }}
        onPointerUp={() => {
          const d = drag.current;
          if (!d) return;
          if (d.node.kind === "company") {
            d.node.fx = null;
            d.node.fy = null;
          }
          sim.current?.alphaTarget(0);
          if (!d.moved) onPick(d.node);
          drag.current = null;
        }}
        onPointerLeave={() => {
          if (drag.current?.node.kind === "company") {
            drag.current.node.fx = null;
            drag.current.node.fy = null;
          }
          drag.current = null;
          sim.current?.alphaTarget(0);
        }}
      >
        <defs>
          <radialGradient id="cp-core">
            <stop offset="0%" stopColor="var(--accent)" stopOpacity="0.5" />
            <stop offset="100%" stopColor="var(--accent)" stopOpacity="0" />
          </radialGradient>
        </defs>
        {/* orbit guide */}
        <ellipse cx={0} cy={0} rx={size.w * 0.36} ry={size.h * 0.36} fill="none" stroke="var(--line)" strokeDasharray="2 6" />
        <circle r={90} fill="url(#cp-core)" />

        <g>
          {links.map((l, i) => {
            const s = l.source as GNode;
            const t = l.target as GNode;
            if (s.x === undefined || t.x === undefined) return null;
            const isYou = s.kind === "you";
            const on = activeNode ? linked.has(s.id) && linked.has(t.id) && (s.id === activeNode.id || t.id === activeNode.id) : false;
            const faded = (focus && l.family !== focus) || (activeNode && !on);
            return (
              <line
                key={i}
                x1={s.x}
                y1={s.y}
                x2={t.x}
                y2={t.y}
                stroke={isYou ? "var(--line-strong)" : familyColor(l.family)}
                strokeOpacity={faded ? 0.04 : on ? 0.9 : isYou ? 0.5 : 0.22}
                strokeWidth={on ? 1.8 : isYou ? 1 : 0.8 + Math.min(2, l.weight * 0.3)}
              />
            );
          })}
        </g>

        <g>
          {/* companies first, then hubs and "you" on top so their labels stay readable */}
          {[...nodes].sort((p, q) => (p.kind === "company" ? 0 : 1) - (q.kind === "company" ? 0 : 1)).map((n) => {
            if (n.x === undefined || n.y === undefined) return null;
            const dim = dimmed(n);
            const isActive = activeNode?.id === n.id;
            const onDown = (e: React.PointerEvent) => {
              e.stopPropagation();
              (e.target as Element).setPointerCapture?.(e.pointerId);
              drag.current = { node: n, moved: false };
            };
            if (n.kind === "you") {
              return (
                <g key={n.id} transform={`translate(${n.x},${n.y})`} opacity={dim ? 0.35 : 1}>
                  <circle r={n.r + 6} fill="var(--bg-elev)" stroke="var(--accent)" strokeOpacity={0.5} />
                  <foreignObject x={-16} y={-16} width={32} height={32}>
                    <Logo size={32} />
                  </foreignObject>
                </g>
              );
            }
            if (n.kind === "hub") {
              return (
                <g
                  key={n.id}
                  transform={`translate(${n.x},${n.y})`}
                  opacity={dim ? 0.25 : 1}
                  className="cursor-pointer"
                  onPointerDown={onDown}
                  onPointerEnter={() => onHover(n)}
                  onPointerLeave={() => onHover(null)}
                >
                  <circle r={n.r + 10} fill={familyColor(n.family)} opacity={0.12} />
                  <circle r={n.r} fill="var(--bg-elev)" stroke={familyColor(n.family)} strokeWidth={3} />
                  <circle r={5} fill={familyColor(n.family)} />
                  <text y={n.r + 18} textAnchor="middle" fontSize={12.5} fontWeight={600} fill="var(--ink)" style={{ paintOrder: "stroke", stroke: "var(--bg-elev)", strokeWidth: 4 }}>
                    {n.label}
                  </text>
                </g>
              );
            }
            const c = n.company!;
            const brightness = 0.35 + 0.65 * Math.max(0, (c.best - 50) / 50);
            return (
              <g
                key={n.id}
                transform={`translate(${n.x},${n.y})`}
                opacity={dim ? 0.12 : 1}
                className="cursor-pointer"
                onPointerDown={onDown}
                onPointerEnter={() => onHover(n)}
                onPointerLeave={() => onHover(null)}
                role="button"
                aria-label={`${c.name}: ${c.jobs.length} jobs, best fit ${c.best}`}
              >
                {/* 24px+ hit target */}
                <circle r={Math.max(12, n.r + 4)} fill="transparent" />
                {c.sent > 0 && <circle r={n.r + 3.5} fill="none" stroke="var(--good)" strokeWidth={2} />}
                <circle r={n.r} fill={familyColor(n.family)} fillOpacity={brightness} stroke={isActive ? "var(--ink)" : "var(--bg-elev)"} strokeWidth={isActive ? 2 : 1.5} />
                {(labelled.has(n.id) || isActive) && (
                  <text y={-n.r - 6} textAnchor="middle" fontSize={11.5} fontWeight={500} fill="var(--ink-2)" style={{ paintOrder: "stroke", stroke: "var(--bg-elev)", strokeWidth: 3.5 }}>
                    {c.name}
                  </text>
                )}
              </g>
            );
          })}
        </g>
      </svg>
    </div>
  );
}
