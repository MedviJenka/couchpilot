import { Database, Eye, EyeOff, KeyRound, LogOut, Monitor, Moon, Palette, ShieldCheck, SlidersHorizontal, Sun, Trash, User } from "lucide-react";
import { useState, type ReactNode } from "react";
import { PageHeader } from "../components/Shell";
import { SetupSteps } from "../components/SetupSteps";
import { SupabaseConnect } from "../components/SupabaseConnect";
import { Badge, Button, Card, Input, Segmented, Switch } from "../components/ui";
import { useStore } from "../data/store";
import { loadClaude, MODELS } from "../lib/models";
import { cn } from "../lib/format";
import { DEFAULT_PREFS, maskKey, setClaudeKey, setPrefs, useClaudeKey, usePrefs, type Effort, type ThemePref } from "../lib/prefs";
import { runtime } from "../lib/runtime";
import { getConnection } from "../lib/supabase";
import { toast } from "../lib/toast";

export default function Settings() {
  return (
    <>
      <PageHeader eyebrow="Settings" title="Make it yours" subtitle="Everything here is stored in this browser only." />
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
        <div className="space-y-4">
          <ClaudeSection />
          <ThresholdSection />
        </div>
        <div className="space-y-4">
          <DataSection />
          <ProfileSection />
        </div>
      </div>
    </>
  );
}

function Section({ icon, title, subtitle, children, delay }: { icon: ReactNode; title: string; subtitle: string; children: ReactNode; delay?: number }) {
  return (
    <Card
      delay={delay}
      title={
        <span className="flex items-center gap-2">
          <span className="grid size-7 place-items-center rounded-lg bg-accent-soft text-accent">{icon}</span>
          {title}
        </span>
      }
      subtitle={subtitle}
    >
      <div className="space-y-4">{children}</div>
    </Card>
  );
}

function Field({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <div>
      <p className="mb-1.5 text-[13px] font-medium text-ink-2">{label}</p>
      {children}
      {hint && <p className="mt-1.5 text-[12px] leading-relaxed text-ink-3">{hint}</p>}
    </div>
  );
}

// ---- Claude --------------------------------------------------------------------------------------------------------------
function ClaudeSection() {
  const prefs = usePrefs();
  const key = useClaudeKey();
  const [draft, setDraft] = useState("");
  const [show, setShow] = useState(false);
  const [testing, setTesting] = useState(false);
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(null);

  const run = async (k: string, save: boolean) => {
    setTesting(true);
    setStatus(null);
    let describe: ((e: unknown) => string) | null = null;
    try {
      const claude = await loadClaude();
      describe = claude.describeError;
      const name = await claude.testKey(k, prefs.claudeModel);
      if (save) {
        setClaudeKey(k);
        setDraft("");
      }
      setStatus({ ok: true, text: `Works with ${name}.` });
    } catch (e) {
      setStatus({ ok: false, text: describe ? describe(e) : e instanceof Error ? e.message : String(e) });
    } finally {
      setTesting(false);
    }
  };

  return (
    <Section icon={<KeyRound className="size-4" />} title="Claude API key" subtitle="Bring your own key: used for the Copilot and per-job analyses" delay={0}>
      {key ? (
        <div className="flex flex-wrap items-center gap-2 rounded-xl border border-line bg-elev-2/60 p-3">
          <Badge tone="good">
            <ShieldCheck className="size-3.5" /> Key set
          </Badge>
          <code className="text-[13px] text-ink-2">{maskKey(key)}</code>
          <span className="flex-1" />
          <Button size="sm" variant="secondary" loading={testing} onClick={() => void run(key, false)}>
            Test
          </Button>
          <Button
            size="sm"
            variant="ghost"
            icon={<Trash className="size-4" />}
            onClick={() => {
              setClaudeKey("");
              setStatus(null);
              toast({ title: "Claude key removed from this browser" });
            }}
          >
            Remove
          </Button>
        </div>
      ) : (
        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (draft.trim()) void run(draft.trim(), true);
          }}
        >
          <Input
            className="flex-1"
            type={show ? "text" : "password"}
            autoComplete="off"
            spellCheck={false}
            placeholder="sk-ant-api…"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            aria-label="Claude API key"
          />
          <button type="button" onClick={() => setShow((s) => !s)} className="grid size-9 place-items-center rounded-xl text-ink-3 hover:bg-elev-2 hover:text-ink" aria-label={show ? "Hide key" : "Show key"}>
            {show ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
          </button>
          <Button type="submit" variant="primary" loading={testing} disabled={!draft.trim()}>
            Test & save
          </Button>
        </form>
      )}
      {status && <p className={cn("text-[13px]", status.ok ? "text-good-ink" : "text-critical-ink")}>{status.text}</p>}

      <div className="flex items-start justify-between gap-4">
        <div>
          <p className="text-[13px] font-medium text-ink-2">Remember on this device</p>
          <p className="mt-0.5 text-[12px] text-ink-3">Off: the key lives in this tab only and is gone when you close it. On: it stays in localStorage until you remove it.</p>
        </div>
        <Switch checked={prefs.rememberKey} onChange={(v) => setPrefs({ rememberKey: v })} label="Remember key on this device" />
      </div>

      <Field label="Model">
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
          {MODELS.map((m) => {
            const active = prefs.claudeModel === m.id;
            return (
              <button
                key={m.id}
                onClick={() => setPrefs({ claudeModel: m.id })}
                aria-pressed={active}
                className={cn("rounded-xl border p-3 text-left transition", active ? "border-accent bg-accent-soft" : "border-line hover:border-line-strong")}
              >
                <p className="text-[13.5px] font-semibold text-ink">{m.label}</p>
                <p className="mt-0.5 text-[12px] text-ink-3">{m.note}</p>
              </button>
            );
          })}
        </div>
      </Field>
      <Field label="Effort" hint="How hard Claude thinks before answering. Higher is slower and uses more tokens.">
        <Segmented<Effort>
          label="Effort"
          size="md"
          value={prefs.claudeEffort}
          onChange={(v) => setPrefs({ claudeEffort: v })}
          options={[
            { value: "low", label: "Low" },
            { value: "medium", label: "Medium" },
            { value: "high", label: "High" },
          ]}
        />
      </Field>
      <p className="rounded-xl bg-elev-2/60 p-3 text-[12px] leading-relaxed text-ink-3">
        Requests go from this browser straight to <code>api.anthropic.com</code> and are billed to your Anthropic account. The page's
        Content-Security-Policy only allows that host, Supabase, and this site. Opus and Sonnet requests opt into Anthropic's server-side refusal fallback.
      </p>
    </Section>
  );
}

// ---- thresholds ------------------------------------------------------------------------------------------------------------
function ThresholdSection() {
  const prefs = usePrefs();
  const num = (v: string, lo: number, hi: number) => Math.max(lo, Math.min(hi, Math.round(Number(v) || 0)));
  return (
    <Section icon={<SlidersHorizontal className="size-4" />} title="Fit thresholds" subtitle="Mirror config/profile.yaml so charts and triage match the CLI" delay={0.05}>
      <div className="grid grid-cols-3 gap-3">
        <Field label="Digest ≥">
          <Input type="number" min={0} max={100} value={prefs.digestMin} onChange={(e) => setPrefs({ digestMin: num(e.target.value, 0, 100) })} aria-label="Digest minimum fit" />
        </Field>
        <Field label="Strong ≥">
          <Input type="number" min={0} max={100} value={prefs.strongMin} onChange={(e) => setPrefs({ strongMin: num(e.target.value, 0, 100) })} aria-label="Strong minimum fit" />
        </Field>
        <Field label="Auto-apply ≥">
          <Input type="number" min={0} max={100} value={prefs.autoMin} onChange={(e) => setPrefs({ autoMin: num(e.target.value, 0, 100) })} aria-label="Auto-apply minimum fit" />
        </Field>
      </div>
      <p className="text-[12px] text-ink-3">
        <code>scoring.digest_min</code>, <code>scoring.strong_min</code> and <code>auto_apply.min_fit</code>. Display only: the pipeline reads its YAML, not these. Edit the YAML on the Config page.
      </p>
      <Button size="sm" variant="ghost" onClick={() => setPrefs({ digestMin: DEFAULT_PREFS.digestMin, strongMin: DEFAULT_PREFS.strongMin, autoMin: DEFAULT_PREFS.autoMin })}>
        Reset to 60 / 80 / 85
      </Button>
    </Section>
  );
}

// ---- data source -----------------------------------------------------------------------------------------------------------
function DataSection() {
  const prefs = usePrefs();
  const { mode, source, auth, email, ownerEmail, signOut, setDemo } = useStore();
  const rt = runtime();
  const configured = mode === "local" || !!getConnection();

  const status =
    source === "demo"
      ? configured
        ? "Demo data is on"
        : "Supabase is not configured: showing demo data"
      : auth === "ready"
        ? mode === "local"
          ? "Live: reading the local database"
          : `Live: signed in as ${email}`
        : auth === "signed_out"
          ? "Configured: sign in to load data"
          : auth === "not_owner"
            ? `Signed in as ${email}, not the owner`
            : auth === "no_owner"
              ? "No owner yet: run uv run couchpilot db set-owner"
              : auth === "needs_migration"
                ? "Database migration not applied yet"
                : auth === "loading"
                  ? "Connecting…"
                  : mode === "local"
                    ? "Local server not reachable"
                    : "Connection problem";

  return (
    <Section
      icon={<Database className="size-4" />}
      title={mode === "local" ? "Data: local database" : "Data: Supabase (remote)"}
      subtitle="Chosen with DB_MODE in the repo's .env; the CLI and this page always use the same store."
      delay={0.02}
    >
      <div className="flex flex-wrap items-center gap-2 rounded-xl border border-line bg-elev-2/60 p-3 text-[13px]">
        <Badge tone={source === "live" && auth === "ready" ? "good" : "neutral"}>{source === "live" && auth === "ready" ? "Live" : source === "demo" ? "Demo" : "Setup"}</Badge>
        <span className="min-w-0 flex-1 text-ink-2">{status}</span>
        {mode === "remote" && source === "live" && email && (
          <Button size="sm" variant="ghost" icon={<LogOut className="size-4" />} onClick={() => void signOut()}>
            Sign out
          </Button>
        )}
      </div>
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-[12.5px]">
        <dt className="text-ink-3">Mode</dt>
        <dd className="text-ink-2">
          {mode === "local" ? (
            <>
              <code>DB_MODE=local</code>: SQLite file served by <code>uv run couchpilot serve</code>
            </>
          ) : (
            <>
              <code>DB_MODE=remote</code>: {rt.supabaseUrl ? <code>{rt.supabaseUrl.replace(/^https:\/\//, "")}</code> : "SUPABASE_URL not set"}
            </>
          )}
        </dd>
        <dt className="text-ink-3">Owner</dt>
        <dd className="text-ink-2">{ownerEmail ?? <>USER_EMAIL is not set in .env</>}</dd>
      </dl>
      <div className="flex items-start justify-between gap-4">
        <div>
          <p className="text-[13px] font-medium text-ink-2">Show demo data</p>
          <p className="mt-0.5 text-[12px] text-ink-3">
            A fictional pipeline for exploring the UI. Decisions are not saved.{!configured && " Always on until Supabase is configured."}
          </p>
        </div>
        <Switch checked={prefs.demo || !configured} disabled={!configured} onChange={(v) => setDemo(v)} label="Show demo data" />
      </div>
      <details className="rounded-xl border border-line p-3 text-[12.5px] text-ink-2">
        <summary className="cursor-pointer font-medium text-ink">Switch between remote and local</summary>
        <ul className="mt-2 list-disc space-y-1.5 pl-5 leading-relaxed">
          <li>
            <b>To local:</b> set <code>DB_MODE=local</code> in <code>.env</code>, copy Supabase down once with <code>uv run couchpilot db pull --replace</code>, then open
            the cockpit with <code>uv run couchpilot serve</code>.
          </li>
          <li>
            <b>Back to remote:</b> push what changed locally with <code>uv run couchpilot migrate-to-supabase --overwrite</code>, set <code>DB_MODE=remote</code>, then
            <code> docker compose up --build -d</code> (or <code>uv run couchpilot serve</code>).
          </li>
          <li>
            <code>uv run couchpilot db status</code> shows which store is active and what it holds.
          </li>
        </ul>
      </details>
      {mode === "remote" && (
        <div className="rounded-xl border border-line p-3">
          <p className="mb-3 text-[13px] font-medium text-ink">Supabase project</p>
          <SupabaseConnect submitLabel="Save" />
        </div>
      )}
      {mode === "remote" && <SetupSteps />}
    </Section>
  );
}

// ---- profile -----------------------------------------------------------------------------------------------------------------
function ProfileSection() {
  const prefs = usePrefs();
  const { mode, email, ownerEmail, signOut } = useStore();
  const isOwner = !!email && !!ownerEmail && email.toLowerCase() === ownerEmail.toLowerCase();
  return (
    <Section icon={<User className="size-4" />} title="You" subtitle="Personal touches" delay={0.07}>
      <Field
        label="Signed in as"
        hint={
          mode === "local"
            ? "Local mode has no sign-in: this is USER_EMAIL from .env."
            : email
              ? isOwner
                ? "This is the owner account (USER_EMAIL), the only one allowed to read the data."
                : `Not the owner. Only ${ownerEmail ?? "USER_EMAIL"} can read the data.`
              : "Not signed in."
        }
      >
        <div className="flex flex-wrap items-center gap-2 rounded-xl border border-line bg-elev-2/60 p-3">
          {email ? <code className="min-w-0 flex-1 truncate text-[13px] text-ink" title={email}>{email}</code> : <span className="flex-1 text-[13px] text-ink-3">—</span>}
          {email && mode === "remote" && <Badge tone={isOwner ? "good" : "neutral"}>{isOwner ? "Owner" : "Not owner"}</Badge>}
          {email && mode === "remote" && (
            <Button size="sm" variant="ghost" icon={<LogOut className="size-4" />} onClick={() => void signOut()}>
              Sign out
            </Button>
          )}
        </div>
      </Field>
      <Field label="Display name" hint="Used in the greeting and by the Copilot.">
        <Input value={prefs.displayName} placeholder="Your first name" onChange={(e) => setPrefs({ displayName: e.target.value.slice(0, 40) })} aria-label="Display name" />
      </Field>
      <Field label="Theme">
        <Segmented<ThemePref>
          label="Theme"
          size="md"
          value={prefs.theme}
          onChange={(v) => setPrefs({ theme: v })}
          options={[
            { value: "system", label: <><Monitor className="size-4" /> System</> },
            { value: "dark", label: <><Moon className="size-4" /> Dark</> },
            { value: "light", label: <><Sun className="size-4" /> Light</> },
          ]}
        />
      </Field>
      <p className="flex items-center gap-2 text-[12px] text-ink-3">
        <Palette className="size-3.5" /> Charts use a colorblind-checked palette in both themes.
      </p>
    </Section>
  );
}
