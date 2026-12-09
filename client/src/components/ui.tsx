import { animate, motion, useInView, useMotionValue, useReducedMotion, useTransform } from "motion/react";
import { forwardRef, useEffect, useId, useRef, useState, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode } from "react";
import { cn } from "../lib/format";
import { STATES, familyColor, familyMeta, fitZone, ZONE_COLOR, ZONE_LABEL, type Thresholds, type Tone } from "../lib/meta";
import type { JobState } from "../lib/types";

// ---- tones -------------------------------------------------------------------------------------------------------------
const TONE: Record<Tone, { fg: string; bg: string; ring: string }> = {
  neutral: { fg: "var(--ink-2)", bg: "var(--bg-elev-2)", ring: "var(--line-strong)" },
  muted: { fg: "var(--ink-3)", bg: "transparent", ring: "var(--line)" },
  brand: { fg: "var(--accent)", bg: "var(--accent-soft)", ring: "color-mix(in oklab, var(--accent) 35%, transparent)" },
  info: { fg: "var(--accent-2)", bg: "color-mix(in oklab, var(--accent-2) 13%, transparent)", ring: "color-mix(in oklab, var(--accent-2) 35%, transparent)" },
  good: { fg: "var(--good-ink)", bg: "color-mix(in oklab, var(--good) 13%, transparent)", ring: "color-mix(in oklab, var(--good) 35%, transparent)" },
  warning: { fg: "var(--warning-ink)", bg: "color-mix(in oklab, var(--warning) 16%, transparent)", ring: "color-mix(in oklab, var(--warning) 40%, transparent)" },
  serious: { fg: "var(--serious-ink)", bg: "color-mix(in oklab, var(--serious) 15%, transparent)", ring: "color-mix(in oklab, var(--serious) 40%, transparent)" },
  critical: { fg: "var(--critical-ink)", bg: "color-mix(in oklab, var(--critical) 14%, transparent)", ring: "color-mix(in oklab, var(--critical) 40%, transparent)" },
};
export function toneStyle(t: Tone) {
  const c = TONE[t];
  return { color: c.fg, background: c.bg, boxShadow: `inset 0 0 0 1px ${c.ring}` };
}

// ---- buttons -----------------------------------------------------------------------------------------------------------
type Variant = "primary" | "secondary" | "ghost" | "good" | "danger" | "outline";
const VARIANT: Record<Variant, string> = {
  primary: "bg-accent text-accent-ink hover:brightness-110 shadow-[0_6px_20px_-8px_var(--accent)]",
  secondary: "bg-elev-2 text-ink border border-line hover:border-line-strong",
  outline: "bg-transparent text-ink border border-line-strong hover:bg-elev-2",
  ghost: "bg-transparent text-ink-2 hover:text-ink hover:bg-elev-2",
  good: "text-white shadow-[0_6px_20px_-8px_var(--good)] hover:brightness-110 [background:var(--good)]",
  danger: "text-white hover:brightness-110 [background:var(--critical)]",
};

interface ButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "onAnimationStart" | "onDrag" | "onDragStart" | "onDragEnd"> {
  variant?: Variant;
  size?: "sm" | "md" | "lg";
  icon?: ReactNode;
  loading?: boolean;
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = "secondary", size = "md", icon, loading, className, children, disabled, ...rest },
  ref,
) {
  const sizes = { sm: "h-8 px-3 text-[13px] gap-1.5 rounded-lg", md: "h-9 px-3.5 text-sm gap-2 rounded-xl", lg: "h-11 px-5 text-[15px] gap-2 rounded-xl" };
  return (
    <motion.button
      ref={ref}
      whileTap={disabled || loading ? undefined : { scale: 0.97 }}
      className={cn(
        "inline-flex select-none items-center justify-center font-medium whitespace-nowrap transition-[filter,background,border-color,color] disabled:cursor-not-allowed disabled:opacity-45",
        sizes[size],
        VARIANT[variant],
        className,
      )}
      disabled={disabled || loading}
      {...rest}
    >
      {loading ? <Spinner /> : icon}
      {children}
    </motion.button>
  );
});

export function IconButton({ label, className, children, ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { label: string }) {
  return (
    <button
      aria-label={label}
      title={label}
      className={cn("inline-grid size-9 place-items-center rounded-xl text-ink-2 transition hover:bg-elev-2 hover:text-ink disabled:opacity-40", className)}
      {...rest}
    >
      {children}
    </button>
  );
}

export function Spinner({ className }: { className?: string }) {
  return (
    <svg className={cn("size-4 animate-spin", className)} viewBox="0 0 24 24" fill="none" aria-hidden>
      <circle cx="12" cy="12" r="9" stroke="currentColor" strokeOpacity="0.25" strokeWidth="3" />
      <path d="M21 12a9 9 0 0 0-9-9" stroke="currentColor" strokeWidth="3" strokeLinecap="round" />
    </svg>
  );
}

// ---- surfaces ----------------------------------------------------------------------------------------------------------
export function Card({
  title,
  subtitle,
  action,
  children,
  className,
  bodyClassName,
  delay = 0,
}: {
  title?: ReactNode;
  subtitle?: ReactNode;
  action?: ReactNode;
  children: ReactNode;
  className?: string;
  bodyClassName?: string;
  delay?: number;
}) {
  return (
    <motion.section
      initial={{ opacity: 0, y: 14 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.45, delay, ease: [0.22, 1, 0.36, 1] }}
      className={cn("card relative flex min-w-0 flex-col", className)}
    >
      {(title || action) && (
        <header className="flex items-start justify-between gap-3 px-5 pt-4">
          <div className="min-w-0">
            {title && <h2 className="text-[15px] font-semibold tracking-tight text-ink">{title}</h2>}
            {subtitle && <p className="mt-0.5 text-[13px] text-ink-3">{subtitle}</p>}
          </div>
          {action && <div className="flex shrink-0 items-center gap-1.5">{action}</div>}
        </header>
      )}
      <div className={cn("min-w-0 flex-1 px-5 pb-5 pt-3", bodyClassName)}>{children}</div>
    </motion.section>
  );
}

export function Skeleton({ className }: { className?: string }) {
  return <div className={cn("shimmer rounded-lg", className)} />;
}

export function EmptyState({ icon, title, body, action }: { icon?: ReactNode; title: string; body?: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center gap-2 px-6 py-10 text-center">
      {icon && <div className="mb-1 grid size-11 place-items-center rounded-2xl bg-elev-2 text-ink-3">{icon}</div>}
      <p className="text-[15px] font-medium text-ink">{title}</p>
      {body && <p className="max-w-sm text-sm text-ink-3">{body}</p>}
      {action && <div className="mt-2">{action}</div>}
    </div>
  );
}

// ---- badges -------------------------------------------------------------------------------------------------------------
export function Badge({ tone = "neutral", children, className, title }: { tone?: Tone; children: ReactNode; className?: string; title?: string }) {
  return (
    <span title={title} className={cn("inline-flex h-6 items-center gap-1 rounded-full px-2 text-[12px] font-medium whitespace-nowrap", className)} style={toneStyle(tone)}>
      {children}
    </span>
  );
}

export function StateBadge({ state, short }: { state: JobState; short?: boolean }) {
  const m = STATES[state] ?? { label: state, short: state, tone: "neutral" as Tone, icon: null, hint: "" };
  const Icon = m.icon;
  return (
    <Badge tone={m.tone} title={m.hint}>
      {Icon && <Icon className="size-3.5" strokeWidth={2.2} aria-hidden />}
      {short ? m.short : m.label}
    </Badge>
  );
}

export function FamilyChip({ family, short = true }: { family: string | null | undefined; short?: boolean }) {
  const m = familyMeta(family);
  return (
    <span className="inline-flex items-center gap-1.5 text-[12.5px] whitespace-nowrap text-ink-2">
      <span className="size-2 shrink-0 rounded-full" style={{ background: familyColor(family) }} aria-hidden />
      {short ? m.short : m.label}
    </span>
  );
}

export function FitPill({ fit, t }: { fit: number | null; t: Thresholds }) {
  if (fit === null) return <span className="text-[13px] text-ink-3">-</span>;
  const zone = fitZone(fit, t);
  return (
    <span className="inline-flex items-center gap-2" title={ZONE_LABEL[zone]}>
      <span className="tnum w-6 text-right text-[13.5px] font-semibold text-ink">{fit}</span>
      <span className="relative h-1.5 w-12 overflow-hidden rounded-full bg-elev-2">
        <span className="absolute inset-y-0 left-0 rounded-full" style={{ width: `${fit}%`, background: ZONE_COLOR[zone] }} />
      </span>
    </span>
  );
}

export function FitRing({ fit, t, size = 64, stroke = 6, label = true }: { fit: number | null; t: Thresholds; size?: number; stroke?: number; label?: boolean }) {
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  const value = fit ?? 0;
  const color = fit === null ? "var(--ink-3)" : ZONE_COLOR[fitZone(value, t)];
  const reduce = useReducedMotion();
  return (
    <div className="relative shrink-0" style={{ width: size, height: size }} role="img" aria-label={fit === null ? "Not scored" : `Fit ${fit} of 100`}>
      <svg width={size} height={size} className="-rotate-90">
        <circle cx={size / 2} cy={size / 2} r={r} stroke="var(--bg-elev-2)" strokeWidth={stroke} fill="none" />
        <motion.circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          stroke={color}
          strokeWidth={stroke}
          strokeLinecap="round"
          fill="none"
          strokeDasharray={c}
          initial={{ strokeDashoffset: c }}
          animate={{ strokeDashoffset: c * (1 - value / 100) }}
          transition={{ duration: reduce ? 0 : 1.1, ease: [0.22, 1, 0.36, 1] }}
        />
      </svg>
      {label && (
        <div className="absolute inset-0 grid place-items-center">
          <span className="font-semibold text-ink" style={{ fontSize: size * 0.3 }}>
            {fit === null ? "-" : <AnimatedNumber value={value} />}
          </span>
        </div>
      )}
    </div>
  );
}

// ---- numbers -----------------------------------------------------------------------------------------------------------
export function AnimatedNumber({ value, decimals = 0, className }: { value: number; decimals?: number; className?: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  const inView = useInView(ref, { once: true });
  const reduce = useReducedMotion();
  const mv = useMotionValue(0);
  const text = useTransform(mv, (v) => v.toLocaleString("en", { minimumFractionDigits: decimals, maximumFractionDigits: decimals }));
  useEffect(() => {
    if (!inView) return;
    if (reduce) {
      mv.set(value);
      return;
    }
    const controls = animate(mv, value, { duration: 0.9, ease: [0.22, 1, 0.36, 1] });
    return () => controls.stop();
  }, [value, inView, reduce, mv]);
  return (
    <motion.span ref={ref} className={className}>
      {text}
    </motion.span>
  );
}

export function Sparkline({ data, color = "var(--series-1)", height = 32, className }: { data: number[]; color?: string; height?: number; className?: string }) {
  const id = useId();
  const w = 120;
  const max = Math.max(1, ...data);
  const step = data.length > 1 ? w / (data.length - 1) : w;
  const pts = data.map((v, i) => [i * step, height - 2 - (v / max) * (height - 6)] as const);
  const line = pts.map(([x, y], i) => `${i ? "L" : "M"}${x.toFixed(1)},${y.toFixed(1)}`).join(" ");
  const area = `${line} L${w},${height} L0,${height} Z`;
  return (
    <svg viewBox={`0 0 ${w} ${height}`} preserveAspectRatio="none" className={cn("w-full", className)} style={{ height }} aria-hidden>
      <defs>
        <linearGradient id={id} x1="0" x2="0" y1="0" y2="1">
          <stop offset="0%" stopColor={color} stopOpacity="0.32" />
          <stop offset="100%" stopColor={color} stopOpacity="0" />
        </linearGradient>
      </defs>
      <motion.path d={area} fill={`url(#${id})`} initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ duration: 0.8 }} />
      <motion.path
        d={line}
        fill="none"
        stroke={color}
        strokeWidth={2}
        strokeLinejoin="round"
        strokeLinecap="round"
        vectorEffect="non-scaling-stroke"
        initial={{ pathLength: 0 }}
        animate={{ pathLength: 1 }}
        transition={{ duration: 1.1, ease: "easeOut" }}
      />
    </svg>
  );
}

// ---- inputs ------------------------------------------------------------------------------------------------------------
export const Input = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement> & { icon?: ReactNode }>(function Input(
  { className, icon, ...rest },
  ref,
) {
  return (
    <label className={cn("flex h-9 items-center gap-2 rounded-xl border border-line bg-elev-2 px-3 text-sm transition focus-within:border-accent", className)}>
      {icon && <span className="text-ink-3">{icon}</span>}
      <input ref={ref} className="min-w-0 flex-1 bg-transparent text-ink outline-none placeholder:text-ink-3" {...rest} />
    </label>
  );
});

export function Segmented<T extends string | number>({
  options,
  value,
  onChange,
  size = "sm",
  label,
}: {
  options: { value: T; label: ReactNode; title?: string }[];
  value: T;
  onChange: (v: T) => void;
  size?: "sm" | "md";
  label: string;
}) {
  const id = useId();
  return (
    <div role="radiogroup" aria-label={label} className="inline-flex rounded-xl border border-line bg-elev-2 p-0.5">
      {options.map((o) => {
        const active = o.value === value;
        return (
          <button
            key={String(o.value)}
            role="radio"
            aria-checked={active}
            title={o.title}
            onClick={() => onChange(o.value)}
            className={cn(
              "relative rounded-[10px] font-medium transition-colors",
              size === "sm" ? "h-7 px-2.5 text-[12.5px]" : "h-8 px-3 text-[13px]",
              active ? "text-ink" : "text-ink-3 hover:text-ink-2",
            )}
          >
            {active && (
              <motion.span
                layoutId={`seg-${id}`}
                className="absolute inset-0 rounded-[10px] bg-elev shadow-[0_1px_2px_rgba(0,0,0,0.18)] ring-1 ring-line"
                transition={{ type: "spring", stiffness: 500, damping: 38 }}
              />
            )}
            <span className="relative z-10 inline-flex items-center gap-1.5">{o.label}</span>
          </button>
        );
      })}
    </div>
  );
}

export function Switch({ checked, onChange, label, disabled }: { checked: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean }) {
  return (
    <button
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cn("relative h-6 w-10 shrink-0 rounded-full transition-colors disabled:opacity-50", checked ? "bg-accent" : "bg-elev-2 ring-1 ring-line-strong")}
    >
      <motion.span
        layout
        transition={{ type: "spring", stiffness: 600, damping: 34 }}
        className={cn("absolute top-1 size-4 rounded-full shadow", checked ? "right-1 bg-accent-ink" : "left-1 bg-ink-3")}
      />
    </button>
  );
}

export function Kbd({ children }: { children: ReactNode }) {
  return (
    <kbd className="inline-flex h-5 min-w-5 items-center justify-center rounded-md border border-line-strong bg-elev-2 px-1 font-sans text-[11px] font-medium text-ink-3">
      {children}
    </kbd>
  );
}

export function Copy({ text, label = "Copy" }: { text: string; label?: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      className="rounded-lg px-2 py-1 text-[12px] font-medium text-ink-3 transition hover:bg-elev-2 hover:text-ink"
      onClick={() => {
        void navigator.clipboard?.writeText(text).then(() => {
          setDone(true);
          window.setTimeout(() => setDone(false), 1400);
        });
      }}
    >
      {done ? "Copied" : label}
    </button>
  );
}
