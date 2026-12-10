/**
 * Runtime config, read once before the app renders: GET /couchpilot.json. One source for every way the page is served:
 *   - `uv run couchpilot serve`: written live from the repo's .env (DB_MODE, USER_EMAIL, public Supabase values)
 *   - `npm run dev`: the Vite dev server writes it from ../.env (vite.config.ts)
 *   - Docker / static hosting: a file written at build time from the same values
 * Only public values ever appear here: the mode, the owner's email, the Supabase URL and the publishable key.
 */
export type DbMode = "remote" | "local";

export interface Runtime {
  /** remote: the browser reads Supabase, signed in as `email`. local: the same-origin /api of `couchpilot serve`. */
  mode: DbMode;
  /** USER_EMAIL: the one account this cockpit belongs to. */
  email: string | null;
  supabaseUrl: string | null;
  supabaseKey: string | null;
}

const FALLBACK: Runtime = { mode: "remote", email: null, supabaseUrl: null, supabaseKey: null };
let current: Runtime = FALLBACK;

export async function loadRuntime(): Promise<void> {
  try {
    const r = await fetch("/couchpilot.json", { cache: "no-store" });
    if (r.ok && (r.headers.get("content-type") ?? "").includes("json")) current = parse(await r.json());
  } catch {
    /* not served: no Supabase and no local server, so the app shows the demo dataset */
  }
}

export function runtime(): Runtime {
  return current;
}

function str(v: unknown): string | null {
  return typeof v === "string" && v.trim() ? v.trim() : null;
}

function parse(raw: unknown): Runtime {
  const o = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  return {
    mode: o.mode === "local" ? "local" : "remote",
    email: str(o.email)?.toLowerCase() ?? null,
    supabaseUrl: str(o.supabaseUrl),
    supabaseKey: str(o.supabaseKey),
  };
}
