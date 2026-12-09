import { CornerDownLeft, Monitor, Moon, RefreshCw, Search, Sun } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useNavigate } from "react-router";
import { useStore } from "../data/store";
import { cn } from "../lib/format";
import { NAV, useJobDrawer } from "../lib/nav";
import { setPrefs } from "../lib/prefs";
import { StateBadge } from "./ui";

interface Item {
  id: string;
  group: string;
  label: ReactNode;
  hint?: ReactNode;
  icon?: ReactNode;
  run: () => void;
}

export function CommandPalette({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [q, setQ] = useState("");
  const [cursor, setCursor] = useState(0);
  const navigate = useNavigate();
  const { rows, refresh } = useStore();
  const drawer = useJobDrawer();
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (open) {
      setQ("");
      setCursor(0);
      window.setTimeout(() => inputRef.current?.focus(), 20);
    }
  }, [open]);

  const items = useMemo<Item[]>(() => {
    const query = q.trim().toLowerCase();
    const pages: Item[] = NAV.map((n) => ({
      id: `nav:${n.to}`,
      group: "Go to",
      label: n.label,
      hint: n.blurb,
      icon: <n.icon className="size-4" />,
      run: () => navigate(n.to),
    }));
    const actions: Item[] = [
      { id: "a:refresh", group: "Actions", label: "Refresh data", icon: <RefreshCw className="size-4" />, run: () => void refresh() },
      { id: "a:dark", group: "Actions", label: "Theme: dark", icon: <Moon className="size-4" />, run: () => setPrefs({ theme: "dark" }) },
      { id: "a:light", group: "Actions", label: "Theme: light", icon: <Sun className="size-4" />, run: () => setPrefs({ theme: "light" }) },
      { id: "a:system", group: "Actions", label: "Theme: follow system", icon: <Monitor className="size-4" />, run: () => setPrefs({ theme: "system" }) },
    ];
    const match = (s: string) => !query || s.toLowerCase().includes(query);
    const out = [...pages.filter((p) => match(String(p.label)) || match(String(p.hint))), ...actions.filter((a) => match(String(a.label)))];
    if (query) {
      const idMatch = query.replace(/^#/, "");
      const jobs = rows
        .filter((r) => r.state !== "filtered_out")
        .filter((r) => (/^\d+$/.test(idMatch) && String(r.id).startsWith(idMatch)) || `${r.company} ${r.title}`.toLowerCase().includes(query))
        .sort((a, b) => (b.fit ?? -1) - (a.fit ?? -1))
        .slice(0, 8)
        .map<Item>((r) => ({
          id: `job:${r.id}`,
          group: "Jobs",
          label: (
            <span className="truncate">
              <span className="text-ink-3">#{r.id}</span> {r.company}: {r.title}
            </span>
          ),
          hint: <StateBadge state={r.state} short />,
          icon: <span className="tnum w-6 text-center text-[12px] font-semibold text-ink-2">{r.fit ?? "-"}</span>,
          run: () => drawer.open(r.id),
        }));
      const companies = [...new Set(rows.filter((r) => r.company.toLowerCase().includes(query) && r.state !== "filtered_out").map((r) => r.company))]
        .slice(0, 4)
        .map<Item>((c) => ({
          id: `co:${c}`,
          group: "Companies",
          label: c,
          hint: "Show all jobs",
          icon: <Search className="size-4" />,
          run: () => navigate(`/jobs?q=${encodeURIComponent(c)}`),
        }));
      return [...jobs, ...companies, ...out];
    }
    return out;
  }, [q, rows, navigate, refresh, drawer]);

  useEffect(() => {
    setCursor(0);
  }, [q]);
  useEffect(() => {
    listRef.current?.querySelector(`[data-idx="${cursor}"]`)?.scrollIntoView({ block: "nearest" });
  }, [cursor]);

  const choose = (i: number) => {
    const it = items[i];
    if (!it) return;
    onClose();
    it.run();
  };

  let lastGroup = "";
  return (
    <AnimatePresence>
      {open && (
        <motion.div className="fixed inset-0 z-[70] flex items-start justify-center px-4 pt-[12vh]" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
          <div className="absolute inset-0 bg-black/45 backdrop-blur-[2px]" onClick={onClose} />
          <motion.div
            role="dialog"
            aria-label="Command palette"
            initial={{ opacity: 0, y: -12, scale: 0.97 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -8, scale: 0.98 }}
            transition={{ type: "spring", stiffness: 480, damping: 36 }}
            className="relative w-full max-w-xl overflow-hidden rounded-2xl border border-line-strong bg-elev shadow-2xl"
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") {
                e.preventDefault();
                setCursor((c) => Math.min(items.length - 1, c + 1));
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                setCursor((c) => Math.max(0, c - 1));
              } else if (e.key === "Enter") {
                e.preventDefault();
                choose(cursor);
              } else if (e.key === "Escape") {
                onClose();
              }
            }}
          >
            <div className="flex items-center gap-3 border-b border-line px-4">
              <Search className="size-5 text-ink-3" />
              <input
                ref={inputRef}
                value={q}
                onChange={(e) => setQ(e.target.value)}
                placeholder="Search jobs (#id, company, title), pages, actions…"
                className="h-14 flex-1 bg-transparent text-[15px] text-ink outline-none placeholder:text-ink-3"
                aria-label="Search"
              />
            </div>
            <div ref={listRef} className="max-h-[52vh] overflow-y-auto p-2">
              {items.length === 0 && <p className="px-3 py-8 text-center text-sm text-ink-3">Nothing matches “{q}”.</p>}
              {items.map((it, i) => {
                const header = it.group !== lastGroup ? it.group : null;
                lastGroup = it.group;
                return (
                  <div key={it.id}>
                    {header && <p className="px-3 pb-1 pt-2.5 text-[11.5px] font-semibold tracking-wide text-ink-3 uppercase">{header}</p>}
                    <button
                      data-idx={i}
                      onMouseMove={() => setCursor(i)}
                      onClick={() => choose(i)}
                      className={cn("flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left text-[14px]", i === cursor ? "bg-elev-2 text-ink" : "text-ink-2")}
                    >
                      <span className="grid w-6 shrink-0 place-items-center text-ink-3">{it.icon}</span>
                      <span className="min-w-0 flex-1 truncate">{it.label}</span>
                      {it.hint && <span className="shrink-0 text-[12.5px] text-ink-3">{it.hint}</span>}
                      {i === cursor && <CornerDownLeft className="size-4 shrink-0 text-ink-3" />}
                    </button>
                  </div>
                );
              })}
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
