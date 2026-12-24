import { AlertTriangle, Code2, FileCog, FilePlus2, ListTree, Plus, RotateCcw, Save, Server, X } from "lucide-react";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { PageHeader } from "../components/Shell";
import { Badge, Button, Card, EmptyState, Input, Segmented, Skeleton, Switch } from "../components/ui";
import { cn } from "../lib/format";
import { toast } from "../lib/toast";

/**
 * The Config page: config/{profile,roles,exclusions,answers}.yaml as forms (or raw YAML), saved through
 * `couchpilot serve` (GET/POST /couchpilot/config). The server validates every save, keeps comments, refuses raising
 * the run caps past the guardrails and refuses any email address (USER_EMAIL in .env is the only one).
 */

type Json = null | boolean | number | string | Json[] | { [k: string]: Json };
type JsonMap = { [k: string]: Json };
type Path = (string | number)[];
type FileName = "profile" | "roles" | "exclusions" | "answers";

interface ConfigFile {
  name: FileName;
  file: string;
  exists: boolean;
  version: string | null;
  text: string;
  data: JsonMap | null;
  error: string | null;
  example: string | null;
}

interface Draft {
  data: JsonMap | null;
  text: string;
}

const FILES: { name: FileName; label: string; blurb: string }[] = [
  { name: "profile", label: "Profile", blurb: "Candidate, CVs, sources, location, scoring, limits and auto-apply" },
  { name: "roles", label: "Roles", blurb: "Role families, which CV goes with each, and the title rules" },
  { name: "exclusions", label: "Exclusions", blurb: "Companies the pipeline must never apply to, and agency patterns" },
  { name: "answers", label: "Answers", blurb: "What application forms are filled with. null = unknown: the job waits for you" },
];

/** Maps whose keys are yours to name: entries can be added and removed. */
const OPEN_MAPS = new Set(["cvs", "families", "prerank_keywords", "custom", "languages"]);

/** Hints and limits by dotted path (list indices as *). Caps mirror the guardrails the server enforces. */
const HINTS: Record<string, { hint?: string; min?: number; max?: number; step?: number }> = {
  "auto_apply.enabled": { hint: "Approve and submit jobs at or above min_fit without waiting for you. Turn on only after you agree with the scores." },
  "auto_apply.min_fit": { min: 0, max: 100 },
  "auto_apply.max_per_day": { min: 0, max: 15 },
  "scoring.digest_min": { hint: "Jobs below this fit stay out of the digest.", min: 0, max: 100 },
  "scoring.strong_min": { min: 0, max: 100 },
  "limits.linkedin_page_views_per_run": { hint: "Guardrail: 40 at most.", min: 0, max: 40 },
  "limits.apply_per_run": { hint: "Guardrail: 15 at most.", min: 0, max: 15 },
  "limits.max_apps_per_company_30d": { hint: "Guardrail: 2 at most.", min: 0, max: 2 },
  "limits.linkedin_wait_seconds": { hint: "Random wait between LinkedIn pages, [min, max]. At least 8 s.", min: 8 },
  "limits.facebook_page_views_per_day": { hint: "Facebook pages /cpilot:facebook may open a day. Guardrail: 30 at most.", min: 0, max: 30 },
  "limits.facebook_group_joins_per_day": { hint: "Facebook groups it may join a day. Guardrail: 3 at most.", min: 0, max: 3 },
  "sources.facebook.groups": { hint: "Facebook job groups to read: names as Facebook shows them, or {name, url}." },
  "sources.facebook.join_new_groups": { hint: "Let /cpilot:facebook join more job groups it finds (3 a day at most)." },
  "families.*.priority": { hint: "0–1: how much you want this kind of role.", min: 0, max: 1, step: 0.05 },
  "levels.junior_penalty": { min: 0, max: 1, step: 0.05 },
  "prerank_keywords.*": { min: -1, max: 1, step: 0.01 },
  "location.preset": { hint: "Built-in city list; only israel exists. Use null elsewhere and fill local_patterns." },
  "sources.boards": { hint: "Companies to watch: name plus greenhouse / lever / comeet slug from their job-board URL." },
  "consent.privacy_policy": { hint: "Required to submit any application." },
};

function hintFor(path: Path) {
  const parts = path.map((p) => (typeof p === "number" ? "*" : p));
  // exact (limits.apply_per_run), else with the user-named key wildcarded (families.<name>.priority)
  return HINTS[parts.join(".")] ?? (parts.length > 1 ? HINTS[[parts[0], "*", ...parts.slice(2)].join(".")] : undefined);
}

const humanize = (k: string | number) => (typeof k === "number" ? `#${k + 1}` : (k.charAt(0).toUpperCase() + k.slice(1)).replace(/_/g, " "));
const isMap = (v: Json | undefined): v is JsonMap => !!v && typeof v === "object" && !Array.isArray(v);
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

function getIn(v: Json | undefined, path: Path): Json | undefined {
  let cur: Json | undefined = v;
  for (const p of path) {
    if (cur === null || cur === undefined || typeof cur !== "object") return undefined;
    cur = Array.isArray(cur) ? cur[p as number] : (cur as JsonMap)[p as string];
  }
  return cur;
}

function setIn(v: Json, path: Path, value: Json | undefined): Json {
  if (!path.length) return value as Json;
  const [head, ...rest] = path;
  if (Array.isArray(v)) {
    const next = v.slice();
    if (value === undefined && !rest.length) next.splice(head as number, 1);
    else next[head as number] = setIn(next[head as number] ?? null, rest, value);
    return next;
  }
  const next: JsonMap = { ...(v as JsonMap) };
  if (value === undefined && !rest.length) delete next[head as string];
  else next[head as string] = setIn(next[head as string] ?? null, rest, value);
  return next;
}

/** An empty value of the same shape, for "Add" on a list of objects. */
function blank(v: Json): Json {
  if (Array.isArray(v)) return [];
  if (isMap(v)) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, blank(x)]));
  if (typeof v === "boolean") return false;
  if (typeof v === "number") return 0;
  return typeof v === "string" ? "" : null;
}

// ---- data ----------------------------------------------------------------------------------------------------------
async function loadFiles(): Promise<ConfigFile[] | null> {
  try {
    const r = await fetch("/couchpilot/config", { cache: "no-store" });
    if (!r.ok || !(r.headers.get("content-type") ?? "").includes("json")) return null;
    return ((await r.json()) as { files: ConfigFile[] }).files;
  } catch {
    return null;
  }
}

export default function Config() {
  const [files, setFiles] = useState<ConfigFile[] | null | undefined>(undefined);
  const [active, setActive] = useState<FileName>("profile");
  const [view, setView] = useState<"form" | "yaml">("form");
  const [drafts, setDrafts] = useState<Partial<Record<FileName, Draft>>>({});
  const [problems, setProblems] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);

  const reload = useCallback(async () => {
    const f = await loadFiles();
    setFiles(f);
    setDrafts({});
    setProblems([]);
  }, []);
  useEffect(() => void reload(), [reload]);

  const file = files?.find((f) => f.name === active);
  const draft: Draft | undefined = file ? (drafts[active] ?? { data: file.data, text: file.text }) : undefined;
  const dirtyOf = (name: FileName) => {
    const f = files?.find((x) => x.name === name);
    const d = drafts[name];
    return !!f && !!d && (!same(d.data, f.data) || d.text !== f.text);
  };
  const formDirty = !!file && !!draft && !same(draft.data, file.data);
  const textDirty = !!file && !!draft && draft.text !== file.text;
  const dirty = formDirty || textDirty;

  const update = (patch: Partial<Draft>) => {
    if (!file || !draft) return;
    setDrafts((d) => ({ ...d, [active]: { ...draft, ...patch } }));
  };

  const save = useCallback(
    async (body: { text?: string; data?: JsonMap }) => {
      if (!file) return;
      if (file.name === "exclusions" && body.data) {
        const before = Array.isArray(file.data?.companies) ? file.data.companies.length : 0;
        const after = Array.isArray(body.data.companies) ? body.data.companies.length : 0;
        if (after < before && !window.confirm(`Remove ${before - after} excluded compan${before - after === 1 ? "y" : "ies"}? The pipeline may then apply to them.`)) return;
      }
      setSaving(true);
      setProblems([]);
      try {
        const r = await fetch("/couchpilot/config", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name: file.name, version: file.version, ...body }),
        });
        const res = (await r.json().catch(() => ({}))) as { file?: ConfigFile; error?: string; problems?: string[] };
        if (r.ok && res.file) {
          setFiles((fs) => fs?.map((f) => (f.name === file.name ? res.file! : f)) ?? fs);
          setDrafts((d) => ({ ...d, [file.name]: undefined }));
          toast({ title: `Saved ${file.file}`, body: "Previous version kept as .bak. The next CLI run uses it.", tone: "good" });
        } else if (r.status === 409) {
          toast({ title: "Changed on disk", body: res.error, tone: "warning" });
        } else {
          setProblems(res.problems ?? [res.error ?? `Save failed (${r.status})`]);
        }
      } catch {
        setProblems(["couchpilot serve is not reachable"]);
      } finally {
        setSaving(false);
      }
    },
    [file],
  );

  const submit = useCallback(() => {
    if (!draft || !dirty || saving) return;
    // Send the representation that was edited: the draft may come from the other view (edited before a file switch).
    void save(textDirty ? { text: draft.text } : { data: draft.data ?? {} });
  }, [draft, dirty, saving, save, textDirty]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        submit();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [submit]);

  const switchView = (v: "form" | "yaml") => {
    if (v === view) return;
    // Every file's draft was edited in the current view; switching would show (and save) stale form data or text.
    const unsaved = FILES.filter((f) => dirtyOf(f.name));
    if (unsaved.length) {
      toast({ title: "Save or revert first", body: `Unsaved ${view === "form" ? "form" : "YAML"} changes in ${unsaved.map((f) => files?.find((x) => x.name === f.name)?.file ?? f.name).join(", ")}.`, tone: "warning" });
      return;
    }
    setView(v);
  };

  const meta = FILES.find((f) => f.name === active)!;

  if (files === undefined)
    return (
      <div className="space-y-4 pt-4">
        <Skeleton className="h-10 w-80" />
        <Skeleton className="h-96 rounded-2xl" />
      </div>
    );

  if (files === null)
    return (
      <>
        <PageHeader eyebrow="Config" title="Your pipeline settings" />
        <Card>
          <EmptyState
            icon={<Server className="size-5" />}
            title="Config editing needs couchpilot serve"
            body={
              <>
                The YAML files live on your machine, so this page edits them through <code>uv run couchpilot serve</code> (either DB_MODE). The Docker image
                is static and can't reach them. With <code>npm run dev</code>, run <code>couchpilot serve</code> alongside it.
              </>
            }
            action={
              <Button size="sm" onClick={() => void reload()} icon={<RotateCcw className="size-4" />}>
                Retry
              </Button>
            }
          />
        </Card>
      </>
    );

  return (
    <>
      <PageHeader
        eyebrow="Config"
        title="Your pipeline settings"
        subtitle="The config/*.yaml files the CLI and /cpilot:scan read. Saves are validated; comments in the files are kept."
        actions={
          <>
            <Segmented
              label="Editor"
              size="md"
              value={view}
              onChange={switchView}
              options={[
                { value: "form", label: <><ListTree className="size-4" /> Form</> },
                { value: "yaml", label: <><Code2 className="size-4" /> YAML</> },
              ]}
            />
            <Button variant="ghost" icon={<RotateCcw className="size-4" />} disabled={!dirty || saving} onClick={() => { setDrafts((d) => ({ ...d, [active]: undefined })); setProblems([]); }}>
              Revert
            </Button>
            <Button variant="primary" icon={<Save className="size-4" />} loading={saving} disabled={!dirty || !file?.exists} onClick={submit} title="Ctrl+S">
              Save
            </Button>
          </>
        }
      />

      <div className="mb-4 flex flex-wrap items-center gap-2">
        {FILES.map((f) => {
          const on = f.name === active;
          const fileState = files.find((x) => x.name === f.name);
          return (
            <button
              key={f.name}
              onClick={() => { setActive(f.name); setProblems([]); }}
              aria-pressed={on}
              className={cn("flex items-center gap-2 rounded-xl border px-3.5 py-2 text-[13.5px] font-medium transition", on ? "border-accent bg-accent-soft text-ink" : "border-line text-ink-2 hover:border-line-strong")}
            >
              <FileCog className="size-4" />
              {f.label}
              {dirtyOf(f.name) && <span className="size-2 rounded-full bg-accent" title="Unsaved changes" />}
              {fileState && !fileState.exists && <Badge tone="warning">missing</Badge>}
            </button>
          );
        })}
        <span className="ml-auto text-[12.5px] text-ink-3">
          <code>{file?.file}</code> · {meta.blurb}
        </span>
      </div>

      {problems.length > 0 && (
        <div role="alert" className="mb-4 rounded-2xl border p-4 text-[13px]" style={{ borderColor: "color-mix(in oklab, var(--critical) 40%, transparent)", background: "color-mix(in oklab, var(--critical) 8%, transparent)" }}>
          <p className="mb-1.5 flex items-center gap-2 font-semibold text-critical-ink">
            <AlertTriangle className="size-4" /> Not saved: fix {problems.length === 1 ? "this" : `these ${problems.length}`}
          </p>
          <ul className="list-disc space-y-0.5 pl-6 text-ink-2">
            {problems.map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ul>
        </div>
      )}

      {file && draft && !file.exists ? (
        <Card>
          <EmptyState
            icon={<FilePlus2 className="size-5" />}
            title={`${file.file} does not exist yet`}
            body={<>Create it from <code>config/{file.name}.example.yaml</code> and edit it here, or run <code>uv run couchpilot init</code>.</>}
            action={
              file.example ? (
                <Button variant="primary" size="sm" loading={saving} onClick={() => void save({ text: file.example! })}>
                  Create from example
                </Button>
              ) : undefined
            }
          />
        </Card>
      ) : file && draft && (view === "yaml" || file.error || !draft.data) ? (
        <Card bodyClassName="p-0">
          {file.error && <p className="px-5 pt-4 text-[13px] text-critical-ink">{file.error}. Fix it as YAML.</p>}
          <textarea
            value={draft.text}
            onChange={(e) => update({ text: e.target.value })}
            spellCheck={false}
            aria-label={`${file.file} as YAML`}
            className="block min-h-[70vh] w-full resize-y rounded-2xl bg-transparent p-5 font-mono text-[12.5px] leading-relaxed text-ink outline-none"
          />
        </Card>
      ) : file && draft?.data ? (
        <FormView data={draft.data} orig={file.data ?? {}} onChange={(data) => update({ data })} />
      ) : null}
    </>
  );
}

// ---- form ----------------------------------------------------------------------------------------------------------
interface EditorProps {
  path: Path;
  value: Json;
  orig: Json | undefined;
  set: (path: Path, value: Json | undefined) => void;
}

function FormView({ data, orig, onChange }: { data: JsonMap; orig: JsonMap; onChange: (d: JsonMap) => void }) {
  const set = (path: Path, value: Json | undefined) => onChange(setIn(data, path, value) as JsonMap);
  const entries = Object.entries(data);
  const scalars = entries.filter(([, v]) => !isMap(v) && !Array.isArray(v));
  const blocks = entries.filter(([, v]) => isMap(v) || Array.isArray(v));
  return (
    <div className="columns-1 gap-4 xl:columns-2">
      {scalars.length > 0 && (
        <SectionCard title="General">
          {scalars.map(([k, v]) => (
            <Field key={k} path={[k]} value={v} orig={orig[k]} set={set} />
          ))}
        </SectionCard>
      )}
      {blocks.map(([k, v], i) => (
        <SectionCard key={k} title={humanize(k)} code={k} hint={hintFor([k])?.hint} delay={Math.min(i, 8) * 0.03}>
          <ValueEditor path={[k]} value={v} orig={orig[k]} set={set} />
        </SectionCard>
      ))}
    </div>
  );
}

function SectionCard({ title, code, hint, delay, children }: { title: string; code?: string; hint?: string; delay?: number; children: ReactNode }) {
  return (
    <div className="mb-4 break-inside-avoid">
      <Card delay={delay} title={<span className="flex items-baseline gap-2">{title}{code && <code className="text-[11.5px] font-normal text-ink-3">{code}</code>}</span>} subtitle={hint}>
        <div className="space-y-3">{children}</div>
      </Card>
    </div>
  );
}

function ValueEditor(props: EditorProps) {
  const { value } = props;
  if (Array.isArray(value)) return <ListEditor {...props} value={value} />;
  if (isMap(value)) return <MapEditor {...props} value={value} />;
  return <Scalar {...props} />;
}

function MapEditor({ path, value, orig, set }: EditorProps & { value: JsonMap }) {
  const open = path.length === 1 && OPEN_MAPS.has(String(path[0]));
  const [newKey, setNewKey] = useState("");
  const sibling = Object.values(value)[0];
  const add = () => {
    const k = newKey.trim();
    if (!k || k in value) return;
    set([...path, k], sibling !== undefined && (isMap(sibling) || Array.isArray(sibling)) ? blank(sibling) : typeof sibling === "number" ? 0 : "");
    setNewKey("");
  };
  return (
    <div className="space-y-3">
      {Object.entries(value).map(([k, v]) => (
        <div key={k} className="group relative">
          <Field path={[...path, k]} value={v} orig={getIn(orig, [k])} set={set} />
          {open && (
            <button
              onClick={() => set([...path, k], undefined)}
              className="absolute top-0 right-0 rounded-md p-0.5 text-ink-3 opacity-0 transition group-hover:opacity-100 hover:text-critical-ink focus:opacity-100"
              aria-label={`Remove ${k}`}
            >
              <X className="size-3.5" />
            </button>
          )}
        </div>
      ))}
      {Object.keys(value).length === 0 && !open && <p className="text-[12.5px] text-ink-3">Empty</p>}
      {open && (
        <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); add(); }}>
          <Input className="flex-1" value={newKey} placeholder={path[0] === "custom" ? "Question, e.g. why_this_company" : "New key"} onChange={(e) => setNewKey(e.target.value)} aria-label={`New key in ${path.join(".")}`} />
          <Button type="submit" size="sm" icon={<Plus className="size-4" />} disabled={!newKey.trim() || newKey.trim() in value}>
            Add
          </Button>
        </form>
      )}
    </div>
  );
}

function Field({ path, value, orig, set }: EditorProps) {
  const key = path[path.length - 1];
  const h = hintFor(path);
  const nested = isMap(value) || (Array.isArray(value) && value.some((x) => isMap(x)));
  if (typeof value === "boolean")
    return (
      <div className="flex items-start justify-between gap-4">
        <Label k={key} hint={h?.hint} />
        <Switch checked={value} onChange={(v) => set(path, v)} label={humanize(key)} />
      </div>
    );
  if (nested)
    return (
      <fieldset className="rounded-xl border border-line p-3">
        <legend className="px-1.5 text-[13px] font-semibold text-ink">{humanize(key)}</legend>
        {h?.hint && <p className="mb-2 text-[12px] text-ink-3">{h.hint}</p>}
        <ValueEditor path={path} value={value} orig={orig} set={set} />
      </fieldset>
    );
  return (
    <div>
      <Label k={key} hint={h?.hint} />
      <div className="mt-1.5">
        <ValueEditor path={path} value={value} orig={orig} set={set} />
      </div>
    </div>
  );
}

function Label({ k, hint }: { k: string | number; hint?: string }) {
  return (
    <div className="min-w-0">
      <p className="text-[13px] font-medium text-ink-2" title={String(k)}>
        {humanize(k)}
      </p>
      {hint && <p className="mt-0.5 text-[12px] leading-relaxed text-ink-3">{hint}</p>}
    </div>
  );
}

function Scalar({ path, value, orig, set }: EditorProps) {
  const h = hintFor(path);
  const label = path.join(".");
  if (typeof value === "boolean") return <Switch checked={value} onChange={(v) => set(path, v)} label={label} />;
  if (typeof value === "number") {
    const isInt = Number.isInteger(value) && !h?.step;
    return (
      <Input
        type="number"
        min={h?.min}
        max={h?.max}
        step={h?.step ?? (isInt ? 1 : "any")}
        value={value}
        onChange={(e) => {
          const n = e.target.value === "" ? 0 : Number(e.target.value);
          if (Number.isFinite(n)) set(path, n);
        }}
        aria-label={label}
      />
    );
  }
  // null or string. A value that was null on load can go back to null (unknown) with the clear button.
  const wasNull = orig === null;
  return (
    <div className="flex items-center gap-1.5">
      <Input
        className={cn("flex-1", /pattern|exclude|regex/i.test(label) && "font-mono text-[12.5px]")}
        value={typeof value === "string" ? value : ""}
        placeholder={value === null ? "not set (null)" : ""}
        spellCheck={false}
        onChange={(e) => {
          const t = e.target.value;
          set(path, t === "" && wasNull ? null : t === "true" && wasNull ? true : t === "false" && wasNull ? false : t);
        }}
        aria-label={label}
      />
      {value !== null && wasNull && (
        <button onClick={() => set(path, null)} className="rounded-md p-1 text-ink-3 hover:text-ink" aria-label={`Clear ${label}`} title="Back to null (unknown)">
          <X className="size-3.5" />
        </button>
      )}
    </div>
  );
}

function ListEditor({ path, value, orig, set }: EditorProps & { value: Json[] }) {
  const label = path.join(".");
  const objects = value.length > 0 && value.every(isMap);
  const numbers = value.length > 0 && value.every((x) => typeof x === "number");
  const long = /pattern|exclude|rules|regex/i.test(label) || value.some((x) => typeof x === "string" && x.length > 28);
  const [draft, setDraft] = useState("");

  if (numbers)
    return (
      <div className="flex gap-2">
        {value.map((x, i) => (
          <Scalar key={i} path={[...path, i]} value={x} orig={getIn(orig, [i])} set={set} />
        ))}
      </div>
    );

  if (objects)
    return (
      <div className="space-y-2.5">
        {value.map((item, i) => {
          const m = item as JsonMap;
          const title = String(m.name ?? m.family ?? m.label ?? `#${i + 1}`);
          return (
            <div key={i} className="rounded-xl border border-line bg-elev-2/40 p-3">
              <div className="mb-2 flex items-center justify-between gap-2">
                <p className="truncate text-[13px] font-semibold text-ink">{title}</p>
                <button onClick={() => set([...path, i], undefined)} className="rounded-md p-1 text-ink-3 hover:text-critical-ink" aria-label={`Remove ${title}`}>
                  <X className="size-4" />
                </button>
              </div>
              <MapEditor path={[...path, i]} value={m} orig={getIn(orig, [i])} set={set} />
            </div>
          );
        })}
        <Button size="sm" variant="ghost" icon={<Plus className="size-4" />} onClick={() => set([...path, value.length], blank(value[0]))}>
          Add {path[path.length - 1] === "companies" ? "company" : "item"}
        </Button>
      </div>
    );

  if (long)
    return (
      <div className="space-y-1.5">
        {value.map((x, i) => (
          <div key={i} className="flex items-center gap-1.5">
            <Input className="flex-1 font-mono text-[12.5px]" value={String(x ?? "")} spellCheck={false} onChange={(e) => set([...path, i], e.target.value)} aria-label={`${label}[${i}]`} />
            <button onClick={() => set([...path, i], undefined)} className="rounded-md p-1 text-ink-3 hover:text-critical-ink" aria-label={`Remove ${label}[${i}]`}>
              <X className="size-3.5" />
            </button>
          </div>
        ))}
        <Button size="sm" variant="ghost" icon={<Plus className="size-4" />} onClick={() => set([...path, value.length], "")}>
          Add
        </Button>
      </div>
    );

  // short strings: chips
  const add = () => {
    const t = draft.trim();
    if (!t || value.includes(t)) return;
    set([...path, value.length], t);
    setDraft("");
  };
  return (
    <div className="flex flex-wrap items-center gap-1.5 rounded-xl border border-line bg-elev-2 p-1.5">
      {value.map((x, i) => (
        <span key={i} className="inline-flex items-center gap-1 rounded-lg bg-elev px-2 py-1 text-[12.5px] text-ink ring-1 ring-line">
          {String(x)}
          <button onClick={() => set([...path, i], undefined)} className="text-ink-3 hover:text-critical-ink" aria-label={`Remove ${String(x)}`}>
            <X className="size-3" />
          </button>
        </span>
      ))}
      <input
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === ",") {
            e.preventDefault();
            add();
          } else if (e.key === "Backspace" && !draft && value.length) set([...path, value.length - 1], undefined);
        }}
        onBlur={add}
        placeholder={value.length ? "" : "Type and press Enter"}
        className="min-w-24 flex-1 bg-transparent px-1.5 py-1 text-[13px] text-ink outline-none placeholder:text-ink-3"
        aria-label={`Add to ${label}`}
      />
    </div>
  );
}
