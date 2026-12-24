import type { RealtimeChannel, Session, SupabaseClient } from "@supabase/supabase-js";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { buildRows } from "../lib/analytics";
import { buildDemoDataset, demoDescription } from "../lib/demo";
import { fmtNum } from "../lib/format";
import { eventsAfter, localApi } from "../lib/local";
import { STATES, canApprove, canReject, canRestore, type Thresholds } from "../lib/meta";
import { setPrefs, usePrefs } from "../lib/prefs";
import { runtime, type DbMode } from "../lib/runtime";
import { getSupabase, supabaseApi, whoAmI } from "../lib/supabase";
import { toast } from "../lib/toast";
import { DEFAULT_COMPANY_CAP, type DataApi, type Dataset, type Decision, type JobRow, type JobState, type PipelineEvent } from "../lib/types";

/**
 * One provider for "where does the data come from and is it fresh":
 *   demo  - built-in fictional dataset (nothing configured, or the viewer chose it)
 *   live  - DB_MODE=remote: the Supabase project, read as the owner (USER_EMAIL); kept fresh by Realtime on public.events
 *           DB_MODE=local:  `couchpilot serve` over the local SQLite file; kept fresh by polling its events
 */
export type Source = "demo" | "live";
export type AuthStatus = "loading" | "unconfigured" | "signed_out" | "not_owner" | "no_owner" | "needs_migration" | "ready" | "error";
export type SyncStatus = "idle" | "loading" | "live" | "polling" | "error";

interface StoreValue {
  /** DB_MODE from .env, as served in /couchpilot.json. */
  mode: DbMode;
  source: Source;
  auth: AuthStatus;
  authError: string | null;
  /** Who is signed in (remote) or USER_EMAIL (local). */
  email: string | null;
  /** USER_EMAIL: the one account this cockpit belongs to. */
  ownerEmail: string | null;
  sync: SyncStatus;
  syncError: string | null;
  lastSync: number | null;
  loading: boolean;
  data: Dataset | null;
  /** Applications per company per 30 days, from config/profile.yaml limits (via the active store). */
  companyCap: number;
  /** Changes whenever the data source or the signed-in session changes: per-session UI state keys on it. */
  session: number;
  rows: JobRow[];
  byId: Map<number, JobRow>;
  thresholds: Thresholds;
  fresh: Set<number>;
  pending: Set<number>;
  refresh: () => Promise<void>;
  decide: (id: number, decision: Decision, opts?: { silent?: boolean }) => Promise<boolean>;
  description: (id: number) => Promise<string | null>;
  sendLink: (email: string) => Promise<void>;
  signInWithGoogle: () => Promise<void>;
  verifyCode: (email: string, code: string) => Promise<void>;
  signOut: () => Promise<void>;
  setDemo: (on: boolean) => void;
}

const Ctx = createContext<StoreValue | null>(null);

export function useStore(): StoreValue {
  const v = useContext(Ctx);
  if (!v) throw new Error("useStore outside <StoreProvider>");
  return v;
}

const DECISION_TARGET: Record<Decision, JobState> = { approve: "approved", reject: "rejected", restore: "scored" };
const POLL_MS = 5 * 60_000; // remote: backstop for Realtime
const LOCAL_POLL_MS = 4_000; // local: new events from `couchpilot serve`

function nowIso(): string {
  return new Date().toISOString().replace(/\.\d{3}Z$/, "+00:00");
}

export function StoreProvider({ children }: { children: ReactNode }) {
  const prefs = usePrefs();
  const rt = runtime(); // fixed for the page's lifetime: loaded before the first render (main.tsx)
  const mode = rt.mode;
  const sb: SupabaseClient | null = useMemo(() => (mode === "remote" ? getSupabase() : null), [mode]);
  const api: DataApi | null = useMemo(() => (mode === "local" ? localApi : sb ? supabaseApi(sb) : null), [mode, sb]);
  const source: Source = !api || prefs.demo ? "demo" : "live";

  const [session, setSession] = useState<Session | null>(null);
  const [auth, setAuth] = useState<AuthStatus>(api ? "loading" : "unconfigured");
  const [authError, setAuthError] = useState<string | null>(null);
  const [data, setData] = useState<Dataset | null>(null);
  const [sync, setSync] = useState<SyncStatus>("idle");
  const [syncError, setSyncError] = useState<string | null>(null);
  const [lastSync, setLastSync] = useState<number | null>(null);
  const [fresh, setFresh] = useState<Set<number>>(new Set());
  const [pending, setPending] = useState<Set<number>>(new Set());
  const [sessionGen, setSessionGen] = useState(0);
  const dataRef = useRef<Dataset | null>(null);
  dataRef.current = data;
  const lastSyncRef = useRef<number | null>(null);
  lastSyncRef.current = lastSync;

  const thresholds = useMemo<Thresholds>(
    () => ({ digestMin: prefs.digestMin, strongMin: prefs.strongMin, autoMin: prefs.autoMin }),
    [prefs.digestMin, prefs.strongMin, prefs.autoMin],
  );

  // ---- session (remote only; local mode has no sign-in, its first load decides) -------------------------------------
  useEffect(() => {
    if (mode === "local") return;
    if (!sb) {
      setAuth("unconfigured");
      setSession(null);
      return;
    }
    let alive = true;
    setAuth("loading");
    sb.auth.getSession().then(({ data: d, error }) => {
      if (!alive) return;
      if (error) setAuthError(error.message);
      setSession(d.session);
      if (!d.session) setAuth("signed_out");
    });
    const { data: sub } = sb.auth.onAuthStateChange((_event, s) => {
      if (!alive) return;
      setSession(s);
      if (!s) setAuth("signed_out");
    });
    return () => {
      alive = false;
      sub.subscription.unsubscribe();
    };
  }, [sb, mode]);

  // ---- ownership (remote): only USER_EMAIL, set with `couchpilot db set-owner`, may read --------------------------
  const userId = session?.user.id ?? null;
  useEffect(() => {
    if (!sb || !userId) return;
    let alive = true;
    whoAmI(sb).then((r) => {
      if (!alive) return;
      if (!r.ok) {
        setAuth(r.reason === "missing_migration" ? "needs_migration" : "error");
        setAuthError(r.message);
      } else {
        setAuth(r.who.owner ? "ready" : r.who.owner_set ? "not_owner" : "no_owner");
        setAuthError(null);
      }
    });
    return () => {
      alive = false;
    };
  }, [sb, userId]);

  // ---- loading -----------------------------------------------------------------------------------------------------
  const lastEventId = useRef(0);
  // Bumped by every load and every source / session change: a response that lands after a newer one started, after a
  // switch to demo, or after sign-out is dropped instead of overwriting the current data.
  const epoch = useRef(0);
  // Bumped only on source / session change: queued live updates from before it never touch the new data.
  const sessionEpoch = useRef(0);
  const loadLive = useCallback(
    async (quiet = false) => {
      if (!api) return;
      const mine = ++epoch.current;
      if (!quiet) setSync((s) => (s === "live" ? s : "loading"));
      try {
        const ds = await api.loadDataset();
        if (mine !== epoch.current) return;
        lastEventId.current = Math.max(lastEventId.current, ds.events.at(-1)?.id ?? 0);
        setData(ds);
        setLastSync(Date.now());
        setSyncError(null);
        setSync((s) => (s === "loading" || s === "error" || s === "idle" ? "polling" : s));
        if (mode === "local") setAuth("ready");
      } catch (e) {
        if (mine !== epoch.current) return;
        const message = e instanceof Error ? e.message : String(e);
        setSyncError(message);
        setSync("error");
        if (mode === "local" && !dataRef.current) {
          setAuth("error");
          setAuthError(message);
        }
      }
    },
    [api, mode],
  );

  // Source switch: never let one source's data (or in-flight loads) show under the other.
  useEffect(() => {
    epoch.current++;
    sessionEpoch.current++;
    setSessionGen((g) => g + 1);
    lastEventId.current = 0;
    if (source === "demo") {
      setData(buildDemoDataset());
      setLastSync(Date.now());
      setSync("idle");
      setSyncError(null);
      return;
    }
    setData(null);
    setSync("idle");
    if (mode === "local") void loadLive(); // its result sets auth to ready or error
  }, [source, mode, loadLive]);

  // Remote: load once the owner is confirmed; drop the data whenever that stops being true.
  useEffect(() => {
    if (mode === "local" || source !== "live") return;
    if (auth !== "ready") {
      epoch.current++;
      sessionEpoch.current++;
      setData(null);
      return;
    }
    void loadLive();
  }, [source, auth, loadLive, mode]);

  // ---- live updates: events is the change log; re-read only the jobs it names ------------------------------------
  const flushTimer = useRef<number | null>(null);
  const queued = useRef<{ ids: Set<number>; events: PipelineEvent[]; full: boolean }>({ ids: new Set(), events: [], full: false });

  const flush = useCallback(async () => {
    flushTimer.current = null;
    const batch = queued.current;
    queued.current = { ids: new Set(), events: [], full: false };
    if (!api) return;
    const mine = sessionEpoch.current;
    if (batch.full) {
      await loadLive(true);
    } else if (batch.ids.size) {
      try {
        const part = await api.loadJobsById([...batch.ids]);
        if (mine !== sessionEpoch.current) return;
        setData((prev) => (prev ? mergePartial(prev, part, batch.ids) : prev));
      } catch (e) {
        setSyncError(e instanceof Error ? e.message : String(e));
      }
    }
    if (mine !== sessionEpoch.current) return;
    setData((prev) => (prev ? { ...prev, events: mergeEvents(prev.events, batch.events) } : prev));
    setLastSync(Date.now());
    markFresh(batch.ids);
    announce(batch.events, dataRef.current);
  }, [api, loadLive]); // eslint-disable-line react-hooks/exhaustive-deps

  const markFresh = (ids: Set<number>) => {
    if (!ids.size) return;
    setFresh((prev) => new Set([...prev, ...ids]));
    window.setTimeout(() => setFresh((prev) => new Set([...prev].filter((x) => !ids.has(x)))), 8000);
  };

  const enqueue = useCallback(
    (ev: PipelineEvent) => {
      if (ev.id <= lastEventId.current && mode === "local") return;
      lastEventId.current = Math.max(lastEventId.current, ev.id);
      const q = queued.current;
      q.events.push(ev);
      if (ev.event === "discover") q.full = true;
      else if (ev.job_id != null) q.ids.add(Number(ev.job_id));
      if (flushTimer.current === null) flushTimer.current = window.setTimeout(() => void flush(), ev.event === "discover" ? 1500 : 700);
    },
    [flush, mode],
  );

  // Remote: Supabase Realtime on public.events.
  useEffect(() => {
    if (!sb || source !== "live" || auth !== "ready") return;
    let channel: RealtimeChannel | null = sb
      .channel("couchpilot-events")
      .on("postgres_changes", { event: "INSERT", schema: "public", table: "events" }, (payload) => enqueue(payload.new as PipelineEvent))
      .subscribe((status) => {
        if (status === "SUBSCRIBED") setSync("live");
        else if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") setSync("polling");
      });
    return () => {
      if (channel) void sb.removeChannel(channel);
      channel = null;
    };
  }, [sb, source, auth, enqueue]);

  // Local: ask `couchpilot serve` for events newer than the last one seen.
  useEffect(() => {
    if (mode !== "local" || source !== "live" || auth !== "ready") return;
    let alive = true;
    let busy = false;
    const tick = async () => {
      if (busy || document.visibilityState !== "visible") return;
      busy = true;
      try {
        const evs = await eventsAfter(lastEventId.current);
        if (!alive) return;
        evs.forEach(enqueue);
        setSync("live");
        setSyncError(null);
      } catch (e) {
        if (alive) {
          setSync("error");
          setSyncError(e instanceof Error ? e.message : String(e));
        }
      } finally {
        busy = false;
      }
    };
    void tick();
    const t = window.setInterval(() => void tick(), LOCAL_POLL_MS);
    return () => {
      alive = false;
      window.clearInterval(t);
    };
  }, [mode, source, auth, enqueue]);

  // Remote fallback freshness: a slow poll, plus a reload when the tab comes back after a while.
  useEffect(() => {
    if (mode !== "remote" || source !== "live" || auth !== "ready") return;
    const t = window.setInterval(() => {
      if (document.visibilityState === "visible") void loadLive(true);
    }, POLL_MS);
    const onVis = () => {
      if (document.visibilityState === "visible" && Date.now() - (lastSyncRef.current ?? 0) > 2 * 60_000) void loadLive(true);
    };
    document.addEventListener("visibilitychange", onVis);
    return () => {
      window.clearInterval(t);
      document.removeEventListener("visibilitychange", onVis);
    };
  }, [mode, source, auth, loadLive]);
  // Demo: a gentle simulated pulse so the live feed has something to show.
  useEffect(() => {
    if (source !== "demo") return;
    const t = window.setInterval(() => {
      setData((prev) => {
        if (!prev) return prev;
        const candidate = prev.jobs.find((j) => j.state === "described" || (j.state === "candidate" && j.role_family));
        if (!candidate) return prev;
        const fit = 55 + Math.floor(Math.random() * 40);
        const ts = nowIso();
        const ev: PipelineEvent = { id: (prev.events.at(-1)?.id ?? 0) + 1, ts, job_id: candidate.id, event: "state:scored", detail: `fit ${fit}` };
        const family = candidate.role_family ?? "python_backend";
        const jobs = prev.jobs.map((j) => (j.id === candidate.id ? { ...j, state: "scored" as JobState, state_reason: `fit ${fit}`, updated_at: ts } : j));
        const scores = [
          ...prev.scores.filter((s) => s.job_id !== candidate.id),
          {
            job_id: candidate.id, fit, role_family: family, cv_variant: "ai", seniority_ok: 1, location_note: candidate.workplace,
            must_have_gaps: JSON.stringify(["Go"]), why: "Simulated demo score.", cover_note: "Demo cover note.", scored_at: ts,
          },
        ];
        window.setTimeout(() => {
          markFresh(new Set([candidate.id]));
          toast({ tone: "live", title: `Scored #${candidate.id} · fit ${fit}`, body: `${candidate.company}: ${candidate.title}` });
        }, 0);
        return { ...prev, jobs, scores, events: [...prev.events, ev].slice(-1500) };
      });
    }, 45_000);
    return () => window.clearInterval(t);
  }, [source]);

  // ---- derived -----------------------------------------------------------------------------------------------------
  const rows = useMemo(() => (data ? buildRows(data) : []), [data]);
  const byId = useMemo(() => new Map(rows.map((r) => [r.id, r])), [rows]);

  // ---- actions -----------------------------------------------------------------------------------------------------
  const refresh = useCallback(async () => {
    if (source === "demo") {
      setData(buildDemoDataset());
      setLastSync(Date.now());
      return;
    }
    await loadLive();
  }, [source, loadLive]);

  const pendingRef = useRef(new Set<number>());
  const decide = useCallback(
    async (id: number, decision: Decision, opts?: { silent?: boolean }): Promise<boolean> => {
      const row = rowsRef.current.get(id);
      if (!row) return false;
      // A second decision before the first settles (double click, swipe + button) would race it and roll back over it.
      if (pendingRef.current.has(id)) return false;
      const allowed = decision === "approve" ? canApprove(row) : decision === "reject" ? canReject(row) : canRestore(row);
      if (!allowed) {
        toast({ tone: "warning", title: `#${id} cannot be ${decision === "reject" ? "skipped" : decision + "d"} from ${STATES[row.state].label}` });
        return false;
      }
      const target = DECISION_TARGET[decision];
      const before = row.state;
      const reason = `${decision === "approve" ? "approved" : decision === "reject" ? "rejected" : "restored"} in Couchpilot`;
      const applyLocal = (state: JobState, state_reason: string | null, updated_at: string) =>
        setData((prev) =>
          prev ? { ...prev, jobs: prev.jobs.map((j) => (j.id === id ? { ...j, state, state_reason, updated_at } : j)) } : prev,
        );

      pendingRef.current.add(id);
      setPending((p) => new Set(p).add(id));
      applyLocal(target, reason, nowIso()); // optimistic
      try {
        if (source === "live" && api) {
          const res = await api.decide(id, decision);
          applyLocal(res.state, res.state_reason, res.updated_at);
        } else {
          setData((prev) =>
            prev
              ? { ...prev, events: [...prev.events, { id: (prev.events.at(-1)?.id ?? 0) + 1, ts: nowIso(), job_id: id, event: `state:${target}`, detail: reason }] }
              : prev,
          );
        }
        if (!opts?.silent) {
          const verb = decision === "approve" ? "Approved" : decision === "reject" ? "Skipped" : "Back in the digest";
          toast({
            tone: decision === "approve" ? "good" : "info",
            title: `${verb} · #${id}`,
            body: `${row.company}: ${row.title}${source === "demo" ? " (demo: not saved)" : ""}`,
            action:
              decision !== "restore"
                ? { label: "Undo", run: () => void decideRef.current(id, "restore", { silent: true }).then((ok) => ok && toast({ title: `Undone · #${id}` })) }
                : undefined,
          });
        }
        return true;
      } catch (e) {
        applyLocal(before, row.state_reason, row.updated_at);
        toast({ tone: "critical", title: `Could not update #${id}`, body: e instanceof Error ? e.message : String(e), ttl: 8000 });
        return false;
      } finally {
        pendingRef.current.delete(id);
        setPending((p) => {
          const n = new Set(p);
          n.delete(id);
          return n;
        });
      }
    },
    [source, api],
  );
  const rowsRef = useRef(byId);
  rowsRef.current = byId;
  const decideRef = useRef(decide);
  decideRef.current = decide;

  const description = useCallback(
    async (id: number) => {
      const row = rowsRef.current.get(id);
      if (!row) return null;
      if (source === "demo" || !api) return demoDescription(row);
      return api.loadDescription(id);
    },
    [source, api],
  );

  const sendLink = useCallback(
    async (email: string) => {
      if (!sb) throw new Error("Supabase is not configured");
      const { error } = await sb.auth.signInWithOtp({ email, options: { emailRedirectTo: window.location.origin + window.location.pathname } });
      if (error) throw new Error(error.message);
    },
    [sb],
  );

  // Full-page redirect to Google via Supabase Auth; PKCE + detectSessionInUrl finish the exchange on return.
  const signInWithGoogle = useCallback(async () => {
    if (!sb) throw new Error("Supabase is not configured");
    const { error } = await sb.auth.signInWithOAuth({
      provider: "google",
      options: {
        redirectTo: window.location.origin + window.location.pathname,
        // login_hint preselects the owner's Google account (USER_EMAIL); any other account gets "not the owner".
        queryParams: { prompt: "select_account", ...(rt.email ? { login_hint: rt.email } : {}) },
      },
    });
    if (error) throw new Error(error.message);
  }, [sb, rt.email]);

  const verifyCode = useCallback(
    async (email: string, code: string) => {
      if (!sb) throw new Error("Supabase is not configured");
      const { error } = await sb.auth.verifyOtp({ email, token: code.trim(), type: "email" });
      if (error) throw new Error(error.message);
    },
    [sb],
  );

  const signOut = useCallback(async () => {
    if (sb) await sb.auth.signOut();
    setPrefs({ demo: false }); // signing out always lands on the sign-in gate, never back in the demo
    epoch.current++;
    sessionEpoch.current++;
    setSessionGen((g) => g + 1);
    setData(null);
  }, [sb]);

  const setDemo = useCallback((on: boolean) => setPrefs({ demo: on }), []);

  const value: StoreValue = {
    mode,
    source,
    auth,
    authError,
    email: mode === "local" ? rt.email : (session?.user.email ?? null),
    ownerEmail: rt.email,
    sync: source === "demo" ? "idle" : sync,
    syncError,
    lastSync,
    loading: !data && (source === "demo" || auth === "ready" || auth === "loading"),
    data,
    companyCap: data?.policy.max_apps_per_company_30d ?? DEFAULT_COMPANY_CAP,
    session: sessionGen,
    rows,
    byId,
    thresholds,
    fresh,
    pending,
    refresh,
    decide,
    description,
    sendLink,
    signInWithGoogle,
    verifyCode,
    signOut,
    setDemo,
  };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

// ---- merging -----------------------------------------------------------------------------------------------------------
function mergePartial(prev: Dataset, part: Omit<Dataset, "events" | "policy">, ids: Set<number>): Dataset {
  const jobs = new Map(prev.jobs.map((j) => [j.id, j]));
  for (const j of part.jobs) jobs.set(j.id, j);
  const scores = prev.scores.filter((s) => !ids.has(s.job_id)).concat(part.scores);
  const applications = prev.applications.filter((a) => !ids.has(a.job_id)).concat(part.applications);
  return { ...prev, jobs: [...jobs.values()].sort((a, b) => a.id - b.id), scores, applications };
}

function mergeEvents(prev: PipelineEvent[], add: PipelineEvent[]): PipelineEvent[] {
  if (!add.length) return prev;
  const seen = new Set(prev.map((e) => e.id));
  return [...prev, ...add.filter((e) => !seen.has(e.id))].sort((a, b) => a.id - b.id).slice(-1500);
}

function announce(events: PipelineEvent[], ds: Dataset | null) {
  if (!events.length) return;
  if (events.length === 1) {
    const e = events[0];
    const job = e.job_id != null ? ds?.jobs.find((j) => j.id === Number(e.job_id)) : undefined;
    const state = e.event.startsWith("state:") ? (e.event.slice(6) as JobState) : null;
    const title =
      e.event === "discover"
        ? "Discovery run finished"
        : state && STATES[state]
          ? `${STATES[state].label} · #${e.job_id}`
          : `${e.event}${e.job_id != null ? ` · #${e.job_id}` : ""}`;
    toast({ tone: "live", title, body: job ? `${job.company}: ${job.title}` : (e.detail ?? undefined) });
    return;
  }
  const kinds = new Map<string, number>();
  for (const e of events) {
    const k = e.event.startsWith("state:") ? (STATES[e.event.slice(6) as JobState]?.short ?? e.event) : e.event;
    kinds.set(k, (kinds.get(k) ?? 0) + 1);
  }
  toast({
    tone: "live",
    title: `${fmtNum(events.length)} pipeline updates synced`,
    body: [...kinds.entries()].map(([k, n]) => `${n} ${k.toLowerCase()}`).join(" · "),
  });
}
