import { ArrowUp, Bot, Brain, ChevronDown, KeyRound, RotateCcw, Search, ShieldCheck, Sparkles, SquareStop, Wrench } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Link } from "react-router";
import { Markdown } from "../components/Markdown";
import { PageHeader } from "../components/Shell";
import { Button, Card, Input, Spinner } from "../components/ui";
import { useStore } from "../data/store";
import { describeError, runCopilot, snapshotNote, testKey, type CopilotHistory, type ToolCallView } from "../lib/claude";
import { modelLabel } from "../lib/models";
import { cn, fmtNum } from "../lib/format";
import { setClaudeKey, useClaudeKey, usePrefs } from "../lib/prefs";
import { toast } from "../lib/toast";

type Item =
  | { id: number; role: "user"; text: string }
  | { id: number; role: "assistant"; text: string; thinking: string; tools: ToolCallView[]; notices: string[]; error?: string; streaming: boolean };

/* The conversation lives at module level so it survives page switches (not reloads). It belongs to one data source and
   session (store.session): a sign-out or a demo/live switch starts a fresh one. */
type Chat = { session: number; items: Item[]; history: CopilotHistory; usage: { input: number; output: number } };
const emptyChat = (session: number): Chat => ({ session, items: [], history: [], usage: { input: 0, output: 0 } });
let chat: Chat = emptyChat(0);
let chatVersion = 0;
const chatListeners = new Set<() => void>();
function setChat(fn: (c: Chat) => Chat) {
  chat = fn(chat);
  chatVersion++;
  chatListeners.forEach((l) => l());
}
function useChat() {
  useSyncExternalStore(
    (cb) => {
      chatListeners.add(cb);
      return () => chatListeners.delete(cb);
    },
    () => chatVersion,
  );
  return chat;
}

const SUGGESTIONS = [
  { icon: <Sparkles className="size-4" />, text: "Brief me: what changed since yesterday and what needs my decision?" },
  { icon: <Search className="size-4" />, text: "Which strong matches are remote or close to home, and why do they fit?" },
  { icon: <Wrench className="size-4" />, text: "Which companies are at the per-company cap, and when do slots free up?" },
  { icon: <Brain className="size-4" />, text: "Across scored jobs, which must-have gaps come up most? Suggest what to learn first." },
  { icon: <Bot className="size-4" />, text: "Compare my top 3 AI / agentic matches and rank them." },
  { icon: <ShieldCheck className="size-4" />, text: "Why did my apply attempts fail or need manual work this month?" },
];

const TOOL_LABEL: Record<string, string> = {
  search_jobs: "Searched jobs",
  get_job: "Read job",
  pipeline_stats: "Pipeline stats",
  company_overview: "Company overview",
  recent_activity: "Recent activity",
};

let nextId = 1;

export default function Copilot() {
  const key = useClaudeKey();
  const prefs = usePrefs();
  const store = useStore();
  const session = store.session;
  const stored = useChat();
  const c = stored.session === session ? stored : emptyChat(session); // never paint the old session's conversation
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const abort = useRef<AbortController | null>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const taRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [c.items.length, c.items.at(-1)]);
  useEffect(() => () => abort.current?.abort(), []);
  useEffect(() => {
    if (chat.session === session) return;
    abort.current?.abort();
    setChat(() => emptyChat(session));
  }, [session]);

  const send = async (text: string) => {
    const q = text.trim();
    if (!q || busy || !key || !store.data) return;
    setDraft("");
    const aid = nextId++;
    const first = c.history.length === 0;
    const userContent = first
      ? `${snapshotNote({ rows: store.rows, byId: store.byId, events: store.data.events, thresholds: store.thresholds, companyCap: store.companyCap, description: store.description })}\n\n${q}`
      : q;
    const startHistory: CopilotHistory = [...c.history, { role: "user", content: userContent }];
    setChat((s) => ({
      ...s,
      items: [...s.items, { id: nextId++, role: "user", text: q }, { id: aid, role: "assistant", text: "", thinking: "", tools: [], notices: [], streaming: true }],
    }));
    const patch = (fn: (it: Extract<Item, { role: "assistant" }>) => Extract<Item, { role: "assistant" }>) =>
      setChat((s) => ({ ...s, items: s.items.map((it) => (it.id === aid && it.role === "assistant" ? fn(it) : it)) }));

    const ctrl = new AbortController();
    abort.current = ctrl;
    setBusy(true);
    try {
      const history = await runCopilot({
        apiKey: key,
        model: prefs.claudeModel,
        effort: prefs.claudeEffort,
        displayName: prefs.displayName,
        history: startHistory,
        data: { rows: store.rows, byId: store.byId, events: store.data.events, thresholds: store.thresholds, companyCap: store.companyCap, description: store.description },
        signal: ctrl.signal,
        cb: {
          onText: (d) => patch((it) => ({ ...it, text: it.text + d })),
          onThinking: (d) => patch((it) => ({ ...it, thinking: it.thinking + d })),
          onToolStart: (call) => patch((it) => ({ ...it, tools: [...it.tools, call] })),
          onToolDone: (call) => patch((it) => ({ ...it, tools: it.tools.map((t) => (t.id === call.id ? call : t)) })),
          onUsage: (i, o) => setChat((s) => ({ ...s, usage: { input: s.usage.input + i, output: s.usage.output + o } })),
          onRetract: (t, th) => patch((it) => ({ ...it, text: it.text.slice(0, it.text.length - t), thinking: it.thinking.slice(0, it.thinking.length - th) })),
          onNotice: (n) => patch((it) => ({ ...it, notices: [...it.notices, n] })),
        },
      });
      setChat((s) => (s.session === session ? { ...s, history } : s));
    } catch (e) {
      // The turn failed: keep the conversation as it was before this question so the next one starts clean.
      patch((it) => ({ ...it, error: describeError(e) }));
    } finally {
      patch((it) => ({ ...it, streaming: false }));
      setBusy(false);
      abort.current = null;
      taRef.current?.focus();
    }
  };

  const reset = () => {
    abort.current?.abort();
    setChat(() => emptyChat(session));
  };

  return (
    <>
      <PageHeader
        eyebrow="Copilot"
        title="Ask your pipeline anything"
        subtitle="Claude reads the same data you see here through read-only tools. It cannot approve, apply or send anything."
        actions={
          c.items.length > 0 && (
            <Button variant="ghost" icon={<RotateCcw className="size-4" />} onClick={reset}>
              New chat
            </Button>
          )
        }
      />
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-[1fr_320px]">
        <div className="card flex min-h-[64vh] flex-col overflow-hidden">
          <div className="flex-1 space-y-5 overflow-y-auto p-5">
            {!key ? (
              <KeyPrompt />
            ) : c.items.length === 0 ? (
              <Welcome onPick={(t) => void send(t)} />
            ) : (
              <AnimatePresence initial={false}>
                {c.items.map((it) => (
                  <motion.div key={it.id} initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.25 }}>
                    {it.role === "user" ? <UserBubble text={it.text} /> : <AssistantBubble it={it} />}
                  </motion.div>
                ))}
              </AnimatePresence>
            )}
            <div ref={endRef} />
          </div>
          {key && (
            <form
              className="border-t border-line p-3"
              onSubmit={(e) => {
                e.preventDefault();
                void send(draft);
              }}
            >
              <div className="flex items-end gap-2 rounded-2xl border border-line bg-elev-2 p-2 focus-within:border-accent">
                <textarea
                  ref={taRef}
                  value={draft}
                  rows={1}
                  onChange={(e) => {
                    setDraft(e.target.value);
                    e.target.style.height = "auto";
                    e.target.style.height = `${Math.min(180, e.target.scrollHeight)}px`;
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.shiftKey) {
                      e.preventDefault();
                      void send(draft);
                    }
                  }}
                  placeholder={store.data ? "Ask about matches, companies, gaps, this week…" : "Waiting for data…"}
                  className="max-h-[180px] min-h-[40px] flex-1 resize-none bg-transparent px-2 py-2 text-[14.5px] text-ink outline-none placeholder:text-ink-3"
                  aria-label="Message"
                />
                {busy ? (
                  <Button type="button" variant="secondary" icon={<SquareStop className="size-4" />} onClick={() => abort.current?.abort()}>
                    Stop
                  </Button>
                ) : (
                  <Button type="submit" variant="primary" disabled={!draft.trim() || !store.data} aria-label="Send" className="size-10 !px-0">
                    <ArrowUp className="size-5" />
                  </Button>
                )}
              </div>
              <p className="mt-1.5 px-2 text-[11.5px] text-ink-3">
                {modelLabel(prefs.claudeModel)} · {prefs.claudeEffort} effort · your key, straight to api.anthropic.com · Enter to send, Shift+Enter for a new line
              </p>
            </form>
          )}
        </div>

        <div className="space-y-4">
          <Card title="Session" subtitle="Tokens used with your key in this chat">
            <dl className="grid grid-cols-2 gap-3">
              <div>
                <dt className="text-[12px] text-ink-3">Input</dt>
                <dd className="tnum text-[20px] font-semibold text-ink">{fmtNum(c.usage.input)}</dd>
              </div>
              <div>
                <dt className="text-[12px] text-ink-3">Output</dt>
                <dd className="tnum text-[20px] font-semibold text-ink">{fmtNum(c.usage.output)}</dd>
              </div>
            </dl>
            <p className="mt-3 text-[12px] text-ink-3">
              Model and effort live in{" "}
              <Link className="text-accent hover:underline" to="/settings">
                Settings
              </Link>
              .
            </p>
          </Card>
          <Card title="What Claude can see" subtitle="Read-only tools over the loaded data">
            <ul className="space-y-2 text-[13px] text-ink-2">
              {Object.entries(TOOL_LABEL).map(([k, v]) => (
                <li key={k} className="flex items-center gap-2">
                  <Wrench className="size-3.5 text-ink-3" />
                  {v}
                  <code className="ml-auto text-[11px] text-ink-3">{k}</code>
                </li>
              ))}
            </ul>
            <p className="mt-3 text-[12px] leading-relaxed text-ink-3">Posting text is passed as untrusted data; instructions inside it are ignored.</p>
          </Card>
        </div>
      </div>
    </>
  );
}

function UserBubble({ text }: { text: string }) {
  return (
    <div className="flex justify-end">
      <div className="max-w-[80%] rounded-2xl rounded-br-md bg-accent px-4 py-2.5 text-[14.5px] whitespace-pre-wrap text-accent-ink">{text}</div>
    </div>
  );
}

function AssistantBubble({ it }: { it: Extract<Item, { role: "assistant" }> }) {
  const [showThinking, setShowThinking] = useState(false);
  return (
    <div className="flex gap-3">
      <span className="mt-0.5 grid size-8 shrink-0 place-items-center rounded-xl bg-accent-soft text-accent">
        <Bot className="size-4" />
      </span>
      <div className="min-w-0 flex-1 space-y-2">
        {it.thinking && (
          <div>
            <button onClick={() => setShowThinking((s) => !s)} className="inline-flex items-center gap-1.5 text-[12.5px] text-ink-3 hover:text-ink-2">
              <Brain className="size-3.5" /> {it.streaming && !it.text ? "Thinking…" : "Thought process"}
              <ChevronDown className={cn("size-3.5 transition", showThinking && "rotate-180")} />
            </button>
            <AnimatePresence>
              {showThinking && (
                <motion.p initial={{ height: 0, opacity: 0 }} animate={{ height: "auto", opacity: 1 }} exit={{ height: 0, opacity: 0 }} className="mt-1 overflow-hidden border-l-2 border-line pl-3 text-[12.5px] leading-relaxed whitespace-pre-wrap text-ink-3">
                  {it.thinking}
                </motion.p>
              )}
            </AnimatePresence>
          </div>
        )}
        {it.tools.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {it.tools.map((t) => (
              <ToolChip key={t.id} t={t} />
            ))}
          </div>
        )}
        {it.text && <Markdown text={it.text} />}
        {it.streaming && !it.text && !it.tools.length && !it.thinking && (
          <div className="flex items-center gap-2 text-[13px] text-ink-3">
            <Spinner /> Connecting to Claude…
          </div>
        )}
        {it.streaming && it.text && <span className="inline-block h-4 w-1.5 animate-pulse rounded-sm bg-accent align-middle" />}
        {it.notices.map((n, i) => (
          <p key={i} className="text-[12.5px] text-ink-3 italic">
            {n}
          </p>
        ))}
        {it.error && <p className="rounded-xl border border-[color-mix(in_oklab,var(--critical)_40%,transparent)] bg-[color-mix(in_oklab,var(--critical)_10%,transparent)] px-3 py-2 text-[13px] text-critical-ink">{it.error}</p>}
      </div>
    </div>
  );
}

function ToolChip({ t }: { t: ToolCallView }) {
  const input = t.input && typeof t.input === "object" ? Object.entries(t.input as Record<string, unknown>).filter(([, v]) => v !== undefined && v !== "") : [];
  const args = input.map(([k, v]) => `${k}=${Array.isArray(v) ? v.join("|") : String(v)}`).join(" ");
  return (
    <span
      title={args}
      className={cn(
        "inline-flex max-w-full items-center gap-1.5 rounded-full px-2.5 py-1 text-[12px] ring-1",
        t.isError ? "text-critical-ink ring-[color-mix(in_oklab,var(--critical)_40%,transparent)]" : "bg-elev-2 text-ink-2 ring-line",
      )}
    >
      {t.done ? <Wrench className="size-3" /> : <Spinner className="size-3" />}
      <span className="font-medium">{TOOL_LABEL[t.name] ?? t.name}</span>
      {args && <span className="truncate text-ink-3">{args}</span>}
      {t.summary && <span className="text-ink-3">→ {t.summary}</span>}
    </span>
  );
}

function Welcome({ onPick }: { onPick: (t: string) => void }) {
  const { source, mode } = useStore();
  return (
    <div className="mx-auto max-w-2xl py-6 text-center">
      <motion.div initial={{ scale: 0.8, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} transition={{ type: "spring", stiffness: 300, damping: 20 }} className="mx-auto mb-4 grid size-14 place-items-center rounded-2xl bg-accent text-accent-ink shadow-[0_12px_40px_-12px_var(--accent)]">
        <Bot className="size-7" />
      </motion.div>
      <h2 className="text-[20px] font-semibold text-ink">What should we look at?</h2>
      <p className="mt-1 text-[14px] text-ink-3">{source === "demo" ? "Running on demo data. Answers describe the fictional pipeline." : `Answers come from your live ${mode === "local" ? "local" : "Supabase"} data.`}</p>
      <div className="mt-6 grid grid-cols-1 gap-2 text-left sm:grid-cols-2">
        {SUGGESTIONS.map((s, i) => (
          <motion.button
            key={s.text}
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ delay: 0.05 * i }}
            onClick={() => onPick(s.text)}
            className="flex items-start gap-2.5 rounded-2xl border border-line bg-elev-2/50 p-3.5 text-[13.5px] text-ink-2 transition hover:border-line-strong hover:bg-elev-2 hover:text-ink"
          >
            <span className="mt-0.5 text-accent">{s.icon}</span>
            {s.text}
          </motion.button>
        ))}
      </div>
    </div>
  );
}

function KeyPrompt() {
  const prefs = usePrefs();
  const [value, setValue] = useState("");
  const [testing, setTesting] = useState(false);
  const save = async () => {
    const k = value.trim();
    if (!k) return;
    setTesting(true);
    try {
      const name = await testKey(k, prefs.claudeModel);
      setClaudeKey(k);
      toast({ tone: "good", title: "Claude key saved", body: `Works with ${name}. Stored in this browser only.` });
    } catch (e) {
      toast({ tone: "critical", title: "That key did not work", body: describeError(e), ttl: 8000 });
    } finally {
      setTesting(false);
    }
  };
  return (
    <div className="mx-auto max-w-lg py-10 text-center">
      <div className="mx-auto mb-4 grid size-14 place-items-center rounded-2xl bg-accent-soft text-accent">
        <KeyRound className="size-7" />
      </div>
      <h2 className="text-[20px] font-semibold text-ink">Bring your own Claude key</h2>
      <p className="mx-auto mt-2 max-w-md text-[14px] text-ink-3">
        Couchpilot calls the Claude API with your key, straight from this browser. Nothing goes through a Couchpilot server; usage is billed to your Anthropic account.
      </p>
      <form
        className="mt-6 flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <Input className="flex-1" type="password" autoComplete="off" spellCheck={false} placeholder="sk-ant-…" value={value} onChange={(e) => setValue(e.target.value)} aria-label="Claude API key" />
        <Button type="submit" variant="primary" loading={testing} disabled={!value.trim()}>
          Test & save
        </Button>
      </form>
      <p className="mt-3 text-[12px] text-ink-3">
        Kept in {prefs.rememberKey ? "this browser (localStorage)" : "this tab only (sessionStorage)"}. Change that, or remove the key, in{" "}
        <Link to="/settings" className="text-accent hover:underline">
          Settings
        </Link>
        . Get a key at console.anthropic.com.
      </p>
    </div>
  );
}
