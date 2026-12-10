import { ArrowRight, DatabaseZap, Lock, Mail, ServerOff, ShieldAlert, Sparkles, UserRoundCheck } from "lucide-react";
import { motion } from "motion/react";
import { useState, type ReactNode } from "react";
import { Ambient, Wordmark } from "../components/chrome";
import { Button, Copy, Input } from "../components/ui";
import { useStore } from "../data/store";
import { SupabaseConnect } from "../components/SupabaseConnect";

/** Shown instead of the app while a live connection is not usable yet. */
export default function Gate() {
  const { auth } = useStore();
  return (
    <div className="relative grid min-h-dvh place-items-center px-4 py-10">
      <Ambient />
      <motion.div
        initial={{ opacity: 0, y: 16, scale: 0.98 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        transition={{ duration: 0.5, ease: [0.22, 1, 0.36, 1] }}
        className="card glass relative z-10 w-full max-w-md p-7"
      >
        <Wordmark />
        <div className="mt-6">
          {auth === "loading" && <Loading />}
          {auth === "signed_out" && <SignIn />}
          {auth === "not_owner" && <NotOwner />}
          {auth === "no_owner" && <NoOwner />}
          {auth === "needs_migration" && <NeedsMigration />}
          {auth === "error" && <ErrorState />}
        </div>
      </motion.div>
    </div>
  );
}

function Shell({ icon, title, body, children }: { icon: ReactNode; title: string; body: ReactNode; children?: ReactNode }) {
  return (
    <div>
      <div className="mb-4 grid size-11 place-items-center rounded-2xl bg-accent-soft text-accent">{icon}</div>
      <h1 className="text-[22px] font-semibold tracking-tight text-ink">{title}</h1>
      <div className="mt-1.5 text-[14px] leading-relaxed text-ink-3">{body}</div>
      {children && <div className="mt-6 space-y-3">{children}</div>}
    </div>
  );
}

function Command({ text }: { text: string }) {
  return (
    <div className="flex items-start gap-2 rounded-xl bg-elev-2 p-3">
      <code className="flex-1 break-all text-[12.5px] text-ink-2">{text}</code>
      <Copy text={text} />
    </div>
  );
}

function DemoLink() {
  const { setDemo } = useStore();
  return (
    <button onClick={() => setDemo(true)} className="inline-flex items-center gap-1.5 text-[13px] font-medium text-ink-3 hover:text-ink">
      <Sparkles className="size-4" /> Explore with demo data instead
    </button>
  );
}

function Loading() {
  const { mode } = useStore();
  return (
    <Shell
      icon={<Lock className="size-5" />}
      title="Connecting…"
      body={mode === "local" ? "Reading the local database through couchpilot serve." : "Checking your Supabase session."}
    />
  );
}

function SignIn() {
  const { sendLink, signInWithGoogle, verifyCode, authError, ownerEmail } = useStore();
  const [email, setEmail] = useState(ownerEmail ?? "");
  const [sent, setSent] = useState(false);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const go = async (fn: () => Promise<void>) => {
    setBusy(true);
    setErr(null);
    try {
      await fn();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  if (!sent) {
    return (
      <Shell
        icon={<Lock className="size-5" />}
        title="Sign in to your cockpit"
        body={
          ownerEmail ? (
            <>
              This cockpit belongs to <b className="text-ink-2">{ownerEmail}</b> (USER_EMAIL). Sign in with that account.
            </>
          ) : (
            "Your pipeline lives in a private Supabase project. Sign in with the account set as USER_EMAIL in .env."
          )
        }
      >
        <Button variant="secondary" className="w-full" size="lg" loading={busy} onClick={() => void go(signInWithGoogle)}>
          <GoogleMark /> Continue with Google
        </Button>
        <div className="flex items-center gap-3 text-[12px] text-ink-3" aria-hidden>
          <span className="h-px flex-1 bg-line" /> or <span className="h-px flex-1 bg-line" />
        </div>
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            void go(async () => {
              await sendLink(email.trim());
              setSent(true);
            });
          }}
        >
          <Input
            type="email"
            required
            autoFocus={!ownerEmail}
            readOnly={!!ownerEmail}
            icon={<Mail className="size-4" />}
            placeholder="you@example.com"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            aria-label="Email"
          />
          <Button type="submit" variant="primary" className="w-full" size="lg" loading={busy} disabled={!email.includes("@")}>
            Email me a sign-in link <ArrowRight className="size-4" />
          </Button>
        </form>
        {(err ?? authError) && <p className="text-[13px] text-critical-ink">{err ?? authError}</p>}
        <DemoLink />
      </Shell>
    );
  }
  return (
    <Shell icon={<Mail className="size-5" />} title="Check your inbox" body={<>We sent a sign-in link to <b className="text-ink-2">{email}</b>. Open it in this browser. If the email shows a 6-digit code, enter it here.</>}>
      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          void go(() => verifyCode(email.trim(), code));
        }}
      >
        <Input className="flex-1" inputMode="numeric" autoComplete="one-time-code" placeholder="123456" value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 10))} aria-label="Code from the email" />
        <Button type="submit" variant="primary" loading={busy} disabled={code.length < 6}>
          Verify
        </Button>
      </form>
      {err && <p className="text-[13px] text-critical-ink">{err}</p>}
      <button className="text-[13px] text-ink-3 hover:text-ink" onClick={() => setSent(false)}>
        {ownerEmail ? "Back" : "Use a different email"}
      </button>
    </Shell>
  );
}

function GoogleMark() {
  return (
    <svg viewBox="0 0 48 48" className="size-4" aria-hidden>
      <path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z" />
      <path fill="#FF3D00" d="M6.3 14.7l6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z" />
      <path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-7.9l-6.5 5C9.5 39.6 16.2 44 24 44z" />
      <path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z" />
    </svg>
  );
}

function NotOwner() {
  const { email, ownerEmail, signOut } = useStore();
  return (
    <Shell
      icon={<ShieldAlert className="size-5" />}
      title="Not this cockpit's owner"
      body={
        <>
          You are signed in as <b className="text-ink-2">{email}</b>, which cannot read the pipeline.
          {ownerEmail ? (
            <>
              {" "}It belongs to <b className="text-ink-2">{ownerEmail}</b>: sign out and sign in with that account.
            </>
          ) : (
            " Only the USER_EMAIL account can."
          )}{" "}
          If you changed USER_EMAIL in .env, make it the owner:
        </>
      }
    >
      <Command text="uv run couchpilot db set-owner" />
      <div className="flex items-center justify-between">
        <Button variant="secondary" onClick={() => window.location.reload()}>
          Check again
        </Button>
        <Button variant="ghost" onClick={() => void signOut()}>
          Sign out
        </Button>
      </div>
      <DemoLink />
    </Shell>
  );
}

function NoOwner() {
  const { email, ownerEmail, signOut } = useStore();
  return (
    <Shell
      icon={<UserRoundCheck className="size-5" />}
      title="No owner yet"
      body={
        <>
          The database is ready, but nobody owns this cockpit yet. On your machine, make USER_EMAIL from .env
          {ownerEmail ? <> (<b className="text-ink-2">{ownerEmail}</b>)</> : null} the owner. You are signed in as{" "}
          <b className="text-ink-2">{email}</b>.
        </>
      }
    >
      <Command text="uv run couchpilot db set-owner" />
      <div className="flex items-center justify-between">
        <Button variant="secondary" onClick={() => window.location.reload()}>
          Check again
        </Button>
        <Button variant="ghost" onClick={() => void signOut()}>
          Sign out
        </Button>
      </div>
    </Shell>
  );
}

function NeedsMigration() {
  const { email, signOut } = useStore();
  return (
    <Shell
      icon={<DatabaseZap className="size-5" />}
      title="Set up the Couchpilot tables"
      body={
        <>
          Signed in{email ? <> as <b className="text-ink-2">{email}</b></> : null}. This Supabase project does not have the dashboard
          tables yet. Run this once in the repo (it uses <code>SUPABASE_ACCESS_TOKEN</code> from <code>.env</code>, from Supabase → Account → Access Tokens), then
          check again:
        </>
      }
    >
      <Command text="uv run couchpilot db setup" />
      <Button variant="secondary" onClick={() => window.location.reload()}>
        Check again
      </Button>
      <details className="text-[12.5px] text-ink-3">
        <summary className="cursor-pointer">Wrong project?</summary>
        <div className="mt-3">
          <SupabaseConnect />
        </div>
      </details>
      <div className="flex items-center justify-between">
        <DemoLink />
        <Button variant="ghost" onClick={() => void signOut()}>
          Sign out
        </Button>
      </div>
    </Shell>
  );
}

function ErrorState() {
  const { authError, signOut, mode } = useStore();
  if (mode === "local") {
    return (
      <Shell icon={<ServerOff className="size-5" />} title="Local server not reachable" body={authError ?? "Unknown error."}>
        <Command text="uv run couchpilot serve" />
        <Button variant="secondary" onClick={() => window.location.reload()}>
          Retry
        </Button>
        <DemoLink />
      </Shell>
    );
  }
  return (
    <Shell icon={<ShieldAlert className="size-5" />} title="Could not reach Supabase" body={authError ?? "Unknown error."}>
      <SupabaseConnect submitLabel="Save and retry" />
      <div className="flex gap-2">
        <Button variant="secondary" onClick={() => window.location.reload()}>
          Retry
        </Button>
        <Button variant="ghost" onClick={() => void signOut()}>
          Sign out
        </Button>
      </div>
      <DemoLink />
    </Shell>
  );
}
