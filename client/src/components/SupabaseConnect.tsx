import { Globe, KeyRound } from "lucide-react";
import { useState } from "react";
import { runtime } from "../lib/runtime";
import { Button, Input } from "./ui";

/**
 * Two fields that write SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY into the repo's .env (POST /couchpilot/env, served by
 * `couchpilot serve` and the Vite dev server), then reload so the page reconnects. Secret keys are refused server-side.
 */
export function SupabaseConnect({ submitLabel = "Save and connect" }: { submitLabel?: string }) {
  const rt = runtime();
  const [url, setUrl] = useState(rt.supabaseUrl ?? "");
  const [key, setKey] = useState(rt.supabaseKey ?? "");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const save = async () => {
    setBusy(true);
    setErr(null);
    // Unchanged values are already in effect (e.g. the Docker build baked them in): nothing to write, just reconnect.
    if (url.trim() === (rt.supabaseUrl ?? "") && key.trim() === (rt.supabaseKey ?? "")) {
      window.location.reload();
      return;
    }
    try {
      const r = await fetch("/couchpilot/env", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ supabaseUrl: url.trim(), supabaseKey: key.trim() }),
      });
      if (r.status === 404 || r.status === 405) {
        throw new Error(
          "This build (Docker) reads .env only when it is built. Change SUPABASE_URL / SUPABASE_PUBLISHABLE_KEY in .env, then run docker compose up --build -d.",
        );
      }
      const body = (await r.json().catch(() => ({}))) as { error?: string };
      if (!r.ok) throw new Error(body.error ?? `Could not save (${r.status}).`);
      window.location.reload();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  };

  const ready = /^https:\/\/\S+\.supabase\.co\/?$/.test(url.trim()) && key.trim().length >= 20;
  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <div className="space-y-1.5">
        <span className="block text-[12.5px] font-medium text-ink-2">Project URL</span>
        <Input
          icon={<Globe className="size-4" />}
          placeholder="https://your-project.supabase.co"
          aria-label="Supabase project URL"
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          autoComplete="off"
          spellCheck={false}
          required
        />
      </div>
      <div className="space-y-1.5">
        <span className="block text-[12.5px] font-medium text-ink-2">Publishable key</span>
        <Input
          icon={<KeyRound className="size-4" />}
          placeholder="sb_publishable_…"
          aria-label="Supabase publishable key"
          value={key}
          onChange={(e) => setKey(e.target.value)}
          autoComplete="off"
          spellCheck={false}
          required
        />
      </div>
      <p className="text-[12px] leading-relaxed text-ink-3">
        Both are in Supabase under Project Settings → API Keys. They are saved to <code>.env</code>. Never paste the secret key.
      </p>
      {err && <p className="text-[13px] text-critical-ink">{err}</p>}
      <Button type="submit" variant="primary" className="w-full" size="lg" loading={busy} disabled={!ready}>
        {submitLabel}
      </Button>
    </form>
  );
}
