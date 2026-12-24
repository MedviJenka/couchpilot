import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, loadEnv, type Plugin } from "vite";
import { envMiddleware } from "./devtools/envfile.mjs";

declare const atob: (data: string) => string; // a Node global; this config has no @types/node

/**
 * The repo root, relative to client/ (npm scripts always run there): its .env configures the CLI and this page alike
 * (DB_MODE, USER_EMAIL, SUPABASE_*). In the Docker build there is no repo .env; the build args arrive as env vars.
 */
const REPO_ROOT = "..";

/**
 * Production Content-Security-Policy, as a <meta> fallback. The exact Supabase host is not baked in (the same dist is
 * served by `couchpilot serve`, which may point at another project later), so this alone would let a script reach any
 * *.supabase.co project. The real guard is the header CSP sent by nginx and couchpilot serve, which names only the
 * configured project's origin: browsers enforce both policies, so the effective connect-src is that exact host plus
 * the Claude API. Dev mode skips it: Vite's HMR preamble is an inline script.
 */
function contentSecurityPolicy(): Plugin {
  const csp = [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    "connect-src 'self' https://*.supabase.co wss://*.supabase.co https://api.anthropic.com",
    // frame-ancestors only works as an HTTP header: nginx.conf and couchpilot serve send it.
    "base-uri 'self'",
    "form-action 'self'",
    "object-src 'none'",
  ].join("; ");
  return {
    name: "couchpilot-csp",
    apply: "build",
    transformIndexHtml: () => [
      { tag: "meta", attrs: { "http-equiv": "Content-Security-Policy", content: csp }, injectTo: "head-prepend" },
    ],
  };
}

function looksSecret(key: string): boolean {
  if (key.startsWith("sb_secret_")) return true;
  const payload = key.split(".")[1];
  if (!payload) return false;
  try {
    return atob(payload.replace(/-/g, "+").replace(/_/g, "/")).includes("service_role");
  } catch {
    return false;
  }
}

/**
 * /couchpilot.json, the page's runtime config (src/lib/runtime.ts), with the same rules as couchpilot/server.py.
 * Only these public values are picked from .env by name: the secret key and database password never reach the page.
 */
function runtimeConfig(env: Record<string, string>) {
  const raw = (env.DB_MODE ?? "").trim().toLowerCase();
  if (raw && !["remote", "supabase", "local", "sqlite"].includes(raw)) {
    throw new Error(`DB_MODE=${raw} in .env: use DB_MODE=remote (Supabase) or DB_MODE=local (SQLite).`);
  }
  const mode = raw === "local" || raw === "sqlite" || (!raw && !!(env.COUCHPILOT_DB || env.JOBHUNTER_DB)) ? "local" : "remote";
  const key = (env.SUPABASE_PUBLISHABLE_KEY ?? "").trim();
  if (key && looksSecret(key)) throw new Error("SUPABASE_PUBLISHABLE_KEY in .env is a secret/service_role key. Use the publishable key.");
  return {
    mode,
    email: (env.USER_EMAIL ?? "").trim().toLowerCase() || null,
    supabaseUrl: mode === "remote" ? (env.SUPABASE_URL ?? "").trim() || null : null,
    supabaseKey: mode === "remote" ? key || null : null,
  };
}

function couchpilotConfig(viteMode: string): Plugin {
  // Repo-root .env files plus the process environment (Docker build args); real environment variables win.
  const readEnv = () => loadEnv(viteMode, REPO_ROOT, "");
  return {
    name: "couchpilot-config",
    configureServer(server) {
      // Re-read on every request, so an edit to .env shows up on the next page reload.
      server.middlewares.use("/couchpilot.json", (_req, res) => {
        res.setHeader("Content-Type", "application/json");
        res.setHeader("Cache-Control", "no-store");
        res.end(JSON.stringify(runtimeConfig(readEnv())));
      });
      // The "Connect Supabase" form: writes SUPABASE_URL + SUPABASE_PUBLISHABLE_KEY to the repo's .env (dev only).
      server.middlewares.use("/couchpilot/env", envMiddleware(`${REPO_ROOT}/.env`));
    },
    generateBundle() {
      // For static hosting (Docker). `couchpilot serve` answers /couchpilot.json itself, from the live .env.
      this.emitFile({ type: "asset", fileName: "couchpilot.json", source: JSON.stringify(runtimeConfig(readEnv()), null, 2) + "\n" });
    },
  };
}

export default defineConfig(({ mode }) => {
  const port = Number(loadEnv(mode, REPO_ROOT, "").COUCHPILOT_PORT) || 8888;
  return {
    plugins: [react(), tailwindcss(), contentSecurityPolicy(), couchpilotConfig(mode)],
    server: {
      port: 5173,
      // DB_MODE=local: the data comes from `uv run couchpilot serve` (run it alongside `npm run dev`).
      // The Config page edits config/*.yaml through couchpilot serve in either mode.
      proxy: { "/api": { target: `http://127.0.0.1:${port}` }, "/couchpilot/config": { target: `http://127.0.0.1:${port}` } },
    },
    build: { chunkSizeWarningLimit: 1600 },
  };
});
