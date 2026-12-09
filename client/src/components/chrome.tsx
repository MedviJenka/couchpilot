import { CircleCheckBig, Info, Radio, TriangleExclamationPoint, X } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useId } from "react";
import { cn } from "../lib/format";
import { dismiss, useToasts, type ToastTone } from "../lib/toast";

export function Logo({ size = 32, className }: { size?: number; className?: string }) {
  const id = useId();
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" className={className} aria-hidden>
      <defs>
        <linearGradient id={`${id}-g`} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="var(--series-7)" />
          <stop offset="0.6" stopColor="var(--series-1)" />
          <stop offset="1" stopColor="var(--series-3)" />
        </linearGradient>
      </defs>
      <rect width="32" height="32" rx="9" fill={`url(#${id}-g)`} />
      {/* flight path */}
      <path d="M6.5 11.5C10 6.5 18 4.5 25.5 7" stroke="white" strokeOpacity="0.85" strokeWidth="1.6" strokeLinecap="round" strokeDasharray="0.1 3.2" fill="none" />
      <path d="M24 5.2l2.6 1.9-2.9 1.2z" fill="white" />
      {/* couch */}
      <rect x="9" y="13.5" width="14" height="6" rx="2.2" fill="white" fillOpacity="0.95" />
      <rect x="6" y="16" width="4.2" height="7.5" rx="2" fill="white" />
      <rect x="21.8" y="16" width="4.2" height="7.5" rx="2" fill="white" />
      <rect x="9.6" y="18.6" width="12.8" height="4.4" rx="1.4" fill="white" fillOpacity="0.8" />
      <path d="M8.2 23.4v2M23.8 23.4v2" stroke="white" strokeWidth="1.6" strokeLinecap="round" />
    </svg>
  );
}

export function Wordmark({ className }: { className?: string }) {
  return (
    <span className={cn("inline-flex items-center gap-2.5", className)}>
      <Logo size={30} />
      <span className="text-[17px] font-semibold tracking-tight text-ink">
        Couch<span className="text-gradient">pilot</span>
      </span>
    </span>
  );
}

export function Ambient() {
  return (
    <>
      <div className="aurora" aria-hidden>
        <span />
        <span />
        <span />
      </div>
      <div className="grid-overlay" aria-hidden />
    </>
  );
}

const TOAST_ICON: Record<ToastTone, typeof Info> = {
  info: Info,
  good: CircleCheckBig,
  warning: TriangleExclamationPoint,
  critical: TriangleExclamationPoint,
  live: Radio,
};
const TOAST_COLOR: Record<ToastTone, string> = {
  info: "var(--accent-2)",
  good: "var(--good)",
  warning: "var(--warning)",
  critical: "var(--critical)",
  live: "var(--accent)",
};

export function Toaster() {
  const toasts = useToasts();
  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-4 z-[80] flex flex-col items-center gap-2 px-4 sm:inset-x-auto sm:right-5 sm:items-end" aria-live="polite">
      <AnimatePresence initial={false}>
        {toasts.map((t) => {
          const Icon = TOAST_ICON[t.tone];
          return (
            <motion.div
              key={t.id}
              layout
              initial={{ opacity: 0, y: 24, scale: 0.96 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, x: 40, transition: { duration: 0.18 } }}
              transition={{ type: "spring", stiffness: 420, damping: 32 }}
              className="glass pointer-events-auto flex w-full max-w-sm items-start gap-3 rounded-2xl border border-line-strong p-3.5 shadow-2xl"
            >
              <span className="mt-0.5 grid size-7 shrink-0 place-items-center rounded-full" style={{ background: `color-mix(in oklab, ${TOAST_COLOR[t.tone]} 18%, transparent)`, color: TOAST_COLOR[t.tone] }}>
                <Icon className="size-4" />
              </span>
              <div className="min-w-0 flex-1">
                <p className="text-[13.5px] font-semibold text-ink">{t.title}</p>
                {t.body && <p className="mt-0.5 line-clamp-2 text-[12.5px] text-ink-2">{t.body}</p>}
              </div>
              {t.action && (
                <button
                  className="shrink-0 rounded-lg px-2 py-1 text-[12.5px] font-semibold text-accent hover:bg-accent-soft"
                  onClick={() => {
                    t.action!.run();
                    dismiss(t.id);
                  }}
                >
                  {t.action.label}
                </button>
              )}
              <button className="shrink-0 rounded-md p-0.5 text-ink-3 hover:text-ink" aria-label="Dismiss" onClick={() => dismiss(t.id)}>
                <X className="size-4" />
              </button>
            </motion.div>
          );
        })}
      </AnimatePresence>
    </div>
  );
}
