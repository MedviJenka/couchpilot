// POST /couchpilot/env for the Vite dev server: the "Connect Supabase" form writes SUPABASE_URL and
// SUPABASE_PUBLISHABLE_KEY into the repo's .env. Same rules as couchpilot/envfile.py and couchpilot/server.py:
// loopback only, JSON from a loopback origin, a real publishable key (never a secret one), other lines kept.
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";

const LOOPBACK = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);
const URL_RE = /^https:\/\/[a-z0-9][a-z0-9-]{2,62}\.supabase\.co$/;
const KEY_RE = /^[A-Za-z0-9_.-]{20,2000}$/;

function jwtRole(key) {
  const parts = key.split(".");
  if (parts.length !== 3) return null;
  try {
    const json = Buffer.from(parts[1].replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8");
    const payload = JSON.parse(json);
    return payload && typeof payload === "object" ? payload.role ?? null : null;
  } catch {
    return null;
  }
}

export function validateSupabase(url, key) {
  url = String(url ?? "").trim().replace(/\/+$/, "");
  key = String(key ?? "").trim();
  if (!URL_RE.test(url)) throw new Error("Project URL must look like https://<project-ref>.supabase.co (Settings → API in Supabase).");
  if (key.startsWith("sb_secret_") || jwtRole(key) === "service_role")
    throw new Error("That is a secret key. Paste the publishable key: it is the only one safe in a browser.");
  if (!KEY_RE.test(key) || !(key.startsWith("sb_publishable_") || jwtRole(key) === "anon"))
    throw new Error("Publishable key must start with sb_publishable_ (or be the legacy anon key).");
  return { url, key };
}

export function setKeys(path, values) {
  const text = existsSync(path) ? readFileSync(path, "utf8").replace(/^﻿/, "") : "";
  const nl = text.includes("\r\n") ? "\r\n" : "\n";
  const out = [];
  const done = new Set();
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/.exec(line);
    const k = m?.[1];
    if (k && k in values) {
      if (!done.has(k)) out.push(`${k}=${values[k]}`);
      done.add(k);
      continue;
    }
    out.push(line);
  }
  while (out.length && out[out.length - 1] === "") out.pop();
  const missing = Object.keys(values).filter((k) => !done.has(k));
  if (missing.length) {
    if (out.length) out.push("");
    out.push("# Set from the Couchpilot dashboard", ...missing.map((k) => `${k}=${values[k]}`));
  }
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, out.join(nl) + nl, "utf8");
  renameSync(tmp, path);
}

function hostname(value) {
  const v = String(value ?? "");
  if (v.startsWith("[")) return v.slice(0, v.indexOf("]") + 1);
  return v.split(":")[0];
}

/** Connect-style middleware for server.middlewares.use("/couchpilot/env", ...). */
export function envMiddleware(envPath) {
  return (req, res) => {
    const send = (status, obj) => {
      res.statusCode = status;
      res.setHeader("Content-Type", "application/json");
      res.setHeader("Cache-Control", "no-store");
      res.end(JSON.stringify(obj));
    };
    if (req.method !== "POST") return send(405, { error: "Method not allowed" });
    if (!LOOPBACK.has(hostname(req.headers.host))) return send(421, { error: "Only on localhost" });
    const origin = req.headers.origin;
    if (origin) {
      let host = "";
      try {
        host = new URL(origin).hostname;
      } catch {
        /* invalid origin */
      }
      if (!LOOPBACK.has(host)) return send(403, { error: "Cross-origin write refused" });
    }
    if (!String(req.headers["content-type"] ?? "").toLowerCase().startsWith("application/json")) return send(415, { error: "Send JSON" });
    let raw = "";
    req.on("data", (chunk) => {
      raw += chunk;
      if (raw.length > 4096) req.destroy();
    });
    req.on("end", () => {
      try {
        const body = JSON.parse(raw || "{}");
        const { url, key } = validateSupabase(body.supabaseUrl, body.supabaseKey);
        setKeys(envPath, { SUPABASE_URL: url, SUPABASE_PUBLISHABLE_KEY: key });
        send(200, { saved: true });
      } catch (e) {
        send(400, { error: e instanceof Error ? e.message : String(e) });
      }
    });
  };
}
