import { Command, LogOut, Menu, Monitor, Moon, RefreshCw, Sun, X } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useEffect, useState, type ReactNode } from "react";
import { NavLink, useLocation } from "react-router";
import { useStore } from "../data/store";
import { ATTENTION_STATES } from "../lib/meta";
import { cn, relTime } from "../lib/format";
import { NAV } from "../lib/nav";
import { resolvedTheme, setPrefs, usePrefs } from "../lib/prefs";
import { Ambient, Wordmark } from "./chrome";
import { IconButton, Kbd } from "./ui";

export function Shell({ children, onCommand }: { children: ReactNode; onCommand: () => void }) {
  const [menu, setMenu] = useState(false);
  const loc = useLocation();
  useEffect(() => {
    setMenu(false);
  }, [loc.pathname]);

  return (
    <div className="relative min-h-dvh">
      <Ambient />
      <aside className="fixed inset-y-0 left-0 z-30 hidden w-[248px] flex-col border-r border-line bg-[color-mix(in_oklab,var(--bg)_70%,transparent)] backdrop-blur-xl lg:flex">
        <SidebarContent />
      </aside>

      <AnimatePresence>
        {menu && (
          <>
            <motion.div className="fixed inset-0 z-40 bg-black/50 lg:hidden" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={() => setMenu(false)} />
            <motion.aside
              className="fixed inset-y-0 left-0 z-50 flex w-[272px] flex-col border-r border-line bg-elev lg:hidden"
              initial={{ x: -290 }}
              animate={{ x: 0 }}
              exit={{ x: -290 }}
              transition={{ type: "spring", stiffness: 380, damping: 36 }}
            >
              <IconButton label="Close menu" className="absolute right-3 top-4" onClick={() => setMenu(false)}>
                <X className="size-5" />
              </IconButton>
              <SidebarContent />
            </motion.aside>
          </>
        )}
      </AnimatePresence>

      <div className="relative z-10 lg:pl-[248px]">
        <Topbar onMenu={() => setMenu(true)} onCommand={onCommand} />
        <main className="mx-auto w-full max-w-[1480px] px-4 pb-16 pt-4 sm:px-6 lg:px-8">{children}</main>
      </div>
    </div>
  );
}

function SidebarContent() {
  const { rows, source, email, signOut, auth, thresholds, mode } = useStore();
  const awaiting = rows.filter((r) => r.state === "scored" && (r.fit ?? 0) >= thresholds.digestMin).length;
  const attention = rows.filter((r) => ATTENTION_STATES.includes(r.state)).length;
  const badges: Record<string, number> = { "/triage": awaiting, "/applications": attention };

  return (
    <>
      <div className="flex h-16 items-center px-5">
        <NavLink to="/" aria-label="Couchpilot home">
          <Wordmark />
        </NavLink>
      </div>
      <nav className="flex-1 space-y-0.5 overflow-y-auto px-3 py-2" aria-label="Main">
        {NAV.map((item) => (
          <NavLink key={item.to} to={item.to} end={item.to === "/"} className="group relative block">
            {({ isActive }) => (
              <span
                className={cn(
                  "relative flex h-10 items-center gap-3 rounded-xl px-3 text-[14px] font-medium transition-colors",
                  isActive ? "text-ink" : "text-ink-3 hover:bg-elev-2/60 hover:text-ink-2",
                )}
              >
                {isActive && (
                  <motion.span
                    layoutId="nav-active"
                    className="absolute inset-0 rounded-xl bg-elev-2 ring-1 ring-line"
                    transition={{ type: "spring", stiffness: 500, damping: 40 }}
                  />
                )}
                {isActive && <motion.span layoutId="nav-bar" className="absolute -left-3 top-2 bottom-2 w-[3px] rounded-r-full bg-accent" />}
                <item.icon className="relative size-[18px]" strokeWidth={isActive ? 2.2 : 1.9} />
                <span className="relative flex-1">{item.label}</span>
                {badges[item.to] ? (
                  <span
                    className={cn(
                      "relative tnum rounded-full px-1.5 text-[11.5px] font-semibold",
                      item.to === "/applications" ? "bg-[color-mix(in_oklab,var(--warning)_20%,transparent)] text-warning-ink" : "bg-accent-soft text-accent",
                    )}
                  >
                    {badges[item.to] > 999 ? "999+" : badges[item.to]}
                  </span>
                ) : null}
              </span>
            )}
          </NavLink>
        ))}
      </nav>
      <div className="space-y-3 border-t border-line p-4">
        <SourceCard />
        {source === "live" && auth === "ready" && (
          <div className="flex items-center gap-2">
            <span className="grid size-8 shrink-0 place-items-center rounded-full bg-accent-soft text-[13px] font-semibold text-accent uppercase">
              {(email ?? "?").slice(0, 1)}
            </span>
            <span className="min-w-0 flex-1 truncate text-[12.5px] text-ink-2" title={email ?? ""}>
              {email}
            </span>
            {mode === "remote" && (
              <IconButton label="Sign out" onClick={() => void signOut()} className="size-8">
                <LogOut className="size-4" />
              </IconButton>
            )}
          </div>
        )}
      </div>
    </>
  );
}

function SourceCard() {
  const { source, sync, auth, setDemo, mode } = useStore();
  if (source === "demo") {
    // A store is configured: leave the demo (remote lands on the sign-in gate). Not configured: Settings is the way out.
    const canExit = auth !== "unconfigured";
    return (
      <div className="rounded-xl border border-dashed border-line-strong p-3 text-[12.5px] text-ink-3">
        <span className="mb-0.5 block font-semibold text-ink-2">Demo data</span>
        {canExit
          ? mode === "local"
            ? "Fictional pipeline. Exit to see your local data."
            : "Fictional pipeline. Sign in to see yours."
          : "Fictional pipeline. Configure Supabase or DB_MODE=local in .env to see yours."}
        {canExit ? (
          <button
            onClick={() => setDemo(false)}
            className="mt-2 flex h-8 w-full items-center justify-center gap-2 rounded-lg bg-elev-2 font-medium text-ink-2 ring-1 ring-line transition hover:text-ink hover:ring-accent"
          >
            <LogOut className="size-4" /> Exit demo
          </button>
        ) : (
          <NavLink to="/settings" className="mt-2 block font-medium text-accent hover:underline">
            Open Settings
          </NavLink>
        )}
      </div>
    );
  }
  const live = mode === "local" ? "Watching the local database for changes." : "Realtime on: changes stream in as they happen.";
  return (
    <div className="rounded-xl bg-elev-2/70 p-3 text-[12.5px] text-ink-3 ring-1 ring-line">
      <span className="mb-0.5 flex items-center gap-2 font-semibold text-ink-2">
        <SyncDot status={sync} /> {mode === "local" ? "Local database" : "Supabase · remote"}
      </span>
      {sync === "live" ? live : sync === "error" ? "Sync error. Retrying on refresh." : "Refreshing every few minutes."}
    </div>
  );
}

export function SyncDot({ status }: { status: string }) {
  const color = status === "live" ? "var(--good)" : status === "error" ? "var(--critical)" : status === "loading" ? "var(--accent-2)" : "var(--ink-3)";
  return (
    <span className={cn("inline-block size-2 rounded-full", status === "live" && "pulse-dot")} style={{ background: color, color }} aria-hidden />
  );
}

function Topbar({ onMenu, onCommand }: { onMenu: () => void; onCommand: () => void }) {
  const { source, sync, lastSync, refresh, syncError } = useStore();
  const prefs = usePrefs();
  const [spinning, setSpinning] = useState(false);
  const [, tick] = useState(0);
  useEffect(() => {
    const t = window.setInterval(() => tick((n) => n + 1), 15_000);
    return () => window.clearInterval(t);
  }, []);
  const theme = prefs.theme;
  const nextTheme = theme === "system" ? (resolvedTheme("system") === "dark" ? "light" : "dark") : theme === "dark" ? "light" : "system";
  const ThemeIcon = theme === "system" ? Monitor : theme === "dark" ? Moon : Sun;

  const label =
    source === "demo"
      ? "Demo data"
      : sync === "live"
        ? `Live · synced ${relTime(lastSync ? new Date(lastSync).toISOString() : null)}`
        : sync === "loading"
          ? "Syncing…"
          : sync === "error"
            ? "Sync error"
            : `Synced ${relTime(lastSync ? new Date(lastSync).toISOString() : null)}`;

  return (
    <header className="sticky top-0 z-20 border-b border-line bg-[color-mix(in_oklab,var(--bg)_72%,transparent)] backdrop-blur-xl">
      <div className="mx-auto flex h-16 max-w-[1480px] items-center gap-3 px-4 sm:px-6 lg:px-8">
        <IconButton label="Open menu" className="lg:hidden" onClick={onMenu}>
          <Menu className="size-5" />
        </IconButton>
        <span className="lg:hidden">
          <Wordmark />
        </span>
        <button
          onClick={onCommand}
          className="ml-auto hidden h-9 w-full max-w-md items-center gap-2 rounded-xl border border-line bg-elev-2/70 px-3 text-left text-[13.5px] text-ink-3 transition hover:border-line-strong hover:text-ink-2 md:flex lg:ml-0"
        >
          <Command className="size-4" />
          <span className="flex-1">Jump to a job, company or page…</span>
          <Kbd>/</Kbd>
        </button>
        <div className="ml-auto flex items-center gap-1.5">
          <span
            className={cn(
              "hidden h-8 items-center gap-2 rounded-full border px-3 text-[12.5px] font-medium sm:inline-flex",
              source === "demo" ? "border-dashed border-line-strong text-ink-3" : "border-line text-ink-2",
            )}
            title={syncError ?? undefined}
          >
            <SyncDot status={source === "demo" ? "idle" : sync} />
            {label}
          </span>
          <IconButton
            label="Refresh now"
            onClick={() => {
              setSpinning(true);
              void refresh().finally(() => window.setTimeout(() => setSpinning(false), 400));
            }}
          >
            <RefreshCw className={cn("size-[18px]", spinning && "animate-spin")} />
          </IconButton>
          <IconButton label={`Theme: ${theme} (switch to ${nextTheme})`} onClick={() => setPrefs({ theme: nextTheme })}>
            <ThemeIcon className="size-[18px]" />
          </IconButton>
          <IconButton label="Command palette" className="md:hidden" onClick={onCommand}>
            <Command className="size-[18px]" />
          </IconButton>
        </div>
      </div>
    </header>
  );
}

export function PageHeader({ eyebrow, title, subtitle, actions }: { eyebrow?: ReactNode; title: ReactNode; subtitle?: ReactNode; actions?: ReactNode }) {
  return (
    <motion.div
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.4, ease: [0.22, 1, 0.36, 1] }}
      className="mb-5 flex flex-wrap items-end justify-between gap-4 pt-2"
    >
      <div className="min-w-0">
        {eyebrow && <p className="mb-1 text-[12.5px] font-semibold tracking-wide text-accent uppercase">{eyebrow}</p>}
        <h1 className="text-[26px] leading-tight font-semibold tracking-tight text-ink sm:text-[30px]">{title}</h1>
        {subtitle && <p className="mt-1 max-w-2xl text-[14px] text-ink-3">{subtitle}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </motion.div>
  );
}
