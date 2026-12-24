"""`couchpilot serve`: the Couchpilot dashboard on this machine, at http://127.0.0.1:<port>.

Serves the built dashboard (client/dist) and /couchpilot.json, the runtime config the page reads first
({mode, email} plus the public Supabase URL and publishable key in remote mode).

DB_MODE=local adds a small JSON API over the local SQLite file:
  GET  /api/dataset?events=1500      jobs (without descriptions), scores, applications, the latest events
  GET  /api/jobs?ids=1,2,3           those jobs with their scores and applications
  GET  /api/jobs/<id>/description    posting text
  GET  /api/events?after=<id>        events newer than <id> (the page polls this; there is no Realtime locally)
  POST /api/jobs/<id>/decision       {"decision": "approve" | "reject" | "restore"}, the rules in decisions.py
  POST /couchpilot/env               {"supabaseUrl", "supabaseKey"}: writes those two keys to .env (envfile.py)

Either mode (both are files on this machine, so not in the static Docker image):
  GET  /couchpilot/config            config/{profile,roles,exclusions,answers}.yaml: text, parsed values, version
  POST /couchpilot/config            {"name", "version", "text" | "data"}: validated and written (configfile.py)

DB_MODE=remote serves only the page: the browser reads Supabase itself, signed in as USER_EMAIL.

It listens on 127.0.0.1 only. A request whose Host is not a loopback name is refused (DNS rebinding), and a write
needs a JSON body from a loopback origin, so another web site cannot post decisions through the browser.
"""

from __future__ import annotations

import base64
import json
import logging
import os
import re
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, unquote, urlsplit

from . import config, configfile, db, decisions, envfile, policy, supabase_cli
from .config import CONFIG_DIR, ROOT, ConfigError, DbMode, Settings, load_settings, user_email

log = logging.getLogger(__name__)

DIST = ROOT / "client" / "dist"
DEFAULT_PORT = 8888
LOOPBACK = {"127.0.0.1", "localhost", "::1"}

JOB_COLUMNS = (
    "id, url, source, ats, company, company_norm, title, title_norm, level, city, category, workplace, linkedin_id, "
    "apply_url, apply_type, role_family, prerank, state, state_reason, first_seen, last_seen, updated_at"
)
SCORE_COLUMNS = "job_id, fit, role_family, cv_variant, seniority_ok, location_note, must_have_gaps, why, cover_note, scored_at"
APP_COLUMNS = "id, job_id, status, company_norm, cv_variant, evidence, note, created_at"
EVENT_COLUMNS = "id, ts, job_id, event, detail"

# Same policy as client/nginx.conf. Python's mimetypes reads the Windows registry, which can call .js text/plain.
CSP_TEMPLATE = (
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; "
    "font-src 'self' data:; connect-src 'self' {supabase}https://api.anthropic.com; "
    "frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'"
)
SETTINGS_FILES = ("profile.yaml", "roles.yaml", "exclusions.yaml")


def csp(mode: DbMode) -> str:
    """connect-src names only the project in SUPABASE_URL (remote), never every *.supabase.co project."""
    supabase = ""
    if mode == "remote":
        url = urlsplit(os.environ.get("SUPABASE_URL", "").strip())
        try:
            host = url.hostname if url.scheme == "https" and url.port is None else None
        except ValueError:
            host = None
        if host and re.fullmatch(r"[a-z0-9.-]+", host):
            supabase = f"https://{host} wss://{host} "
    return CSP_TEMPLATE.format(supabase=supabase)


CONTENT_TYPES = {
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".json": "application/json",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".ico": "image/x-icon",
    ".woff2": "font/woff2",
    ".woff": "font/woff",
    ".txt": "text/plain; charset=utf-8",
}


def looks_secret(key: str) -> bool:
    """A Supabase secret or service_role key, which must never reach a browser."""
    key = key.strip()
    if key.startswith("sb_secret_"):
        return True
    parts = key.split(".")
    if len(parts) == 3:
        try:
            payload = base64.urlsafe_b64decode(parts[1] + "=" * (-len(parts[1]) % 4))
        except ValueError:
            return False
        return b"service_role" in payload
    return False


def runtime_config(mode: DbMode) -> dict[str, Any]:
    """What the page needs to start. Public values only."""
    cfg: dict[str, Any] = {"mode": mode, "email": user_email(), "supabaseUrl": None, "supabaseKey": None}
    if mode == "remote":
        key = os.environ.get("SUPABASE_PUBLISHABLE_KEY", "").strip()
        if key and looks_secret(key):
            raise ConfigError("SUPABASE_PUBLISHABLE_KEY in .env is a secret/service_role key. Use the publishable key.")
        cfg["supabaseUrl"] = os.environ.get("SUPABASE_URL", "").strip() or None
        cfg["supabaseKey"] = key or None
    return cfg


# ---- reads ----------------------------------------------------------------------------------------------------------
def _rows(conn, sql: str, params: tuple = ()) -> list[dict[str, Any]]:
    return [dict(r) for r in conn.execute(sql, params).fetchall()]


def dataset(conn, settings: Settings, events: int = 1500) -> dict[str, Any]:
    latest = _rows(conn, f"SELECT {EVENT_COLUMNS} FROM events ORDER BY id DESC LIMIT ?", (events,))
    return {
        "jobs": _rows(conn, f"SELECT {JOB_COLUMNS} FROM jobs ORDER BY id"),
        "scores": _rows(conn, f"SELECT {SCORE_COLUMNS} FROM scores ORDER BY job_id"),
        "applications": _rows(conn, f"SELECT {APP_COLUMNS} FROM applications ORDER BY id"),
        "events": latest[::-1],
        "policy": {"max_apps_per_company_30d": settings.limits["max_apps_per_company_30d"]},
    }


def jobs_by_id(conn, ids: list[int]) -> dict[str, Any]:
    marks = ",".join("?" * len(ids))
    return {
        "jobs": _rows(conn, f"SELECT {JOB_COLUMNS} FROM jobs WHERE id IN ({marks}) ORDER BY id", tuple(ids)),
        "scores": _rows(conn, f"SELECT {SCORE_COLUMNS} FROM scores WHERE job_id IN ({marks})", tuple(ids)),
        "applications": _rows(conn, f"SELECT {APP_COLUMNS} FROM applications WHERE job_id IN ({marks}) ORDER BY id", tuple(ids)),
    }


def events_after(conn, after: int, limit: int = 500) -> list[dict[str, Any]]:
    return _rows(conn, f"SELECT {EVENT_COLUMNS} FROM events WHERE id > ? ORDER BY id LIMIT ?", (after, limit))


# ---- HTTP -----------------------------------------------------------------------------------------------------------
class ApiError(Exception):
    def __init__(self, status: int, message: str):
        super().__init__(message)
        self.status = status
        self.message = message


def _int(value: str | None, default: int, lo: int, hi: int) -> int:
    try:
        return max(lo, min(hi, int(value))) if value is not None else default
    except ValueError:
        raise ApiError(400, f"not a number: {value!r}") from None


def _hostname(host_header: str) -> str:
    host = host_header.strip().lower()
    if host.startswith("["):
        return host[1 : host.find("]")]
    return host.rsplit(":", 1)[0] if host.count(":") == 1 else host


class CouchpilotServer(ThreadingHTTPServer):
    daemon_threads = True

    def __init__(
        self, port: int, *, mode: DbMode, db_path: Path | None, dist: Path, runtime: dict, settings: Settings,
        env_path: Path = ROOT / ".env", config_dir: Path = CONFIG_DIR,
    ):
        self.mode = mode
        self.env_path = env_path
        self.config_dir = config_dir
        self.db_path = db_path
        self.dist = dist.resolve()
        self.runtime = runtime
        self._settings = settings
        self._settings_lock = threading.Lock()
        self._settings_stamp = self._config_stamp()
        super().__init__(("127.0.0.1", port), Handler)

    def _config_stamp(self) -> tuple[int | None, ...]:
        stamps = []
        for name in SETTINGS_FILES:
            try:
                stamps.append((self.config_dir / name).stat().st_mtime_ns)
            except OSError:
                stamps.append(None)
        return tuple(stamps)

    @property
    def settings(self) -> Settings:
        """Reloaded whenever a config/*.yaml changed (Config page or a hand edit), so approvals never use stale
        exclusions or caps. While a file is missing or invalid, the previous settings stay."""
        with self._settings_lock:
            stamp = self._config_stamp()
            if stamp != self._settings_stamp:
                self._settings_stamp = stamp
                config.settings.cache_clear()
                try:
                    self._settings = load_settings(self.config_dir, self._settings.root)
                except ConfigError as e:
                    log.warning("config not reloaded, keeping the previous settings: %s", e)
            return self._settings

    def open(self):
        if self.db_path is None:
            raise ApiError(404, "No local database: DB_MODE=remote")
        return db.connect(self.db_path)


class Handler(BaseHTTPRequestHandler):
    server: CouchpilotServer
    server_version = "couchpilot"
    sys_version = ""

    def do_GET(self) -> None:
        self._handle("GET")

    def do_POST(self) -> None:
        self._handle("POST")

    def log_request(self, code: int | str = "-", size: int | str = "-") -> None:
        try:
            status = int(code)
        except (TypeError, ValueError):
            return
        if status >= 400:  # errors only: a page load is dozens of requests
            super().log_request(code, size)

    # ---- dispatch ----
    def _handle(self, method: str) -> None:
        try:
            if _hostname(self.headers.get("Host", "")) not in LOOPBACK:
                raise ApiError(421, "Couchpilot only answers on 127.0.0.1 / localhost")
            url = urlsplit(self.path)
            if url.path == "/couchpilot/env":
                if method != "POST":
                    raise ApiError(405, "Method not allowed")
                self._save_env()
            elif url.path == "/couchpilot/config":
                self._config(method)
            elif url.path.startswith("/api/"):
                if self.server.mode != "local":
                    raise ApiError(404, "No local API: DB_MODE=remote, the page reads Supabase")
                self._api(method, url.path, parse_qs(url.query))
            elif method != "GET":
                raise ApiError(405, "Method not allowed")
            elif url.path == "/couchpilot.json":
                self._json(200, self.server.runtime)
            elif url.path == "/healthz":
                self._send(200, b"ok\n", "text/plain; charset=utf-8")
            else:
                self._static(url.path)
        except ApiError as e:
            self._json(e.status, {"error": e.message})
        except Exception:
            log.exception("%s %s failed", method, self.path)
            self._json(500, {"error": "Internal error; see the couchpilot serve console."})

    def _api(self, method: str, path: str, q: dict[str, list[str]]) -> None:
        def one(key: str) -> str | None:
            return (q.get(key) or [None])[0]

        if method == "POST":
            if not (m := re.fullmatch(r"/api/jobs/(\d+)/decision", path)):
                raise ApiError(404, "Unknown API route")
            decision = self._json_body().get("decision")
            conn = self.server.open()
            try:
                with db.transaction(conn):
                    result = decisions.decide(conn, self.server.settings, int(m[1]), str(decision))
            except LookupError as e:
                raise ApiError(404, str(e)) from None
            except decisions.DecisionError as e:
                raise ApiError(409, str(e)) from None
            finally:
                conn.close()
            self._json(200, result)
            return
        if method != "GET":
            raise ApiError(405, "Method not allowed")
        conn = self.server.open()
        try:
            if path == "/api/dataset":
                body: Any = dataset(conn, self.server.settings, _int(one("events"), 1500, 1, 5000))
            elif path == "/api/jobs":
                ids = [int(x) for x in (one("ids") or "").split(",") if x.strip().isdigit()][:500]
                if not ids:
                    raise ApiError(400, "ids=1,2,3 required")
                body = jobs_by_id(conn, ids)
            elif path == "/api/events":
                body = events_after(conn, _int(one("after"), 0, 0, 2**53), _int(one("limit"), 500, 1, 2000))
            elif m := re.fullmatch(r"/api/jobs/(\d+)/description", path):
                row = conn.execute("SELECT description FROM jobs WHERE id = ?", (int(m[1]),)).fetchone()
                if row is None:
                    raise ApiError(404, f"Unknown job #{m[1]}")
                body = {"description": row["description"]}
            else:
                raise ApiError(404, "Unknown API route")
        finally:
            conn.close()
        self._json(200, body)

    def _save_env(self) -> None:
        """The dashboard's "Connect Supabase" form: SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY into .env (envfile.py)."""
        body = self._json_body()
        try:
            url, key = envfile.save_supabase(self.server.env_path, str(body.get("supabaseUrl", "")), str(body.get("supabaseKey", "")))
        except envfile.EnvInputError as e:
            raise ApiError(400, str(e)) from None
        os.environ["SUPABASE_URL"], os.environ["SUPABASE_PUBLISHABLE_KEY"] = url, key
        self.server.runtime = runtime_config(self.server.mode)
        self._json(200, {"saved": True, "runtime": self.server.runtime})

    def _config(self, method: str) -> None:
        """The Config page: read every config/*.yaml, or validate and write one (configfile.py)."""
        cfg_dir = self.server.config_dir
        if method == "GET":
            self._json(200, {"files": configfile.read_all(cfg_dir)})
            return
        if method != "POST":
            raise ApiError(405, "Method not allowed")
        body = self._json_body(max_bytes=configfile.MAX_BYTES * 2)
        try:
            saved = configfile.save(
                cfg_dir, str(body.get("name")), body.get("version"), text=body.get("text"), data=body.get("data")
            )
        except configfile.ConfigInputError as e:
            self._json(400, {"error": e.problems[0], "problems": e.problems})
            return
        except configfile.ConfigConflict as e:
            raise ApiError(409, str(e)) from None
        response: dict[str, Any] = {"saved": True, "file": saved}
        settings = self.server.settings  # picks up the new file through its mtime
        if self.server.mode == "remote" and str(body.get("name")).removesuffix(".yaml") in ("profile", "exclusions"):
            # The dashboard's remote approvals read the cap and exclusions from couchpilot.policy.
            try:
                conn = supabase_cli.connect_app()  # the Supabase CLI login; no password
                try:
                    policy.push(conn, settings)
                finally:
                    conn.close()
            except Exception as e:
                log.exception("policy push to Supabase failed")
                response["warning"] = f"Saved, but the Supabase policy was not updated ({type(e).__name__}); save again."
        self._json(200, response)

    def _json_body(self, max_bytes: int = 4096) -> dict[str, Any]:
        """Writes come only from this dashboard: JSON content type (a cross-site form cannot send it without a CORS
        preflight, which this server never grants) and, when the browser says, a loopback same-site origin."""
        origin = self.headers.get("Origin")
        if origin and (urlsplit(origin).hostname or "") not in LOOPBACK:
            raise ApiError(403, "Cross-origin write refused")
        if self.headers.get("Sec-Fetch-Site", "same-origin") not in ("same-origin", "same-site", "none"):
            raise ApiError(403, "Cross-site write refused")
        if not (self.headers.get("Content-Type") or "").lower().startswith("application/json"):
            raise ApiError(415, "Send JSON")
        length = _int(self.headers.get("Content-Length"), 0, 0, 1 << 20)
        if length > max_bytes:
            raise ApiError(413, "Body too large")
        try:
            body = json.loads(self.rfile.read(length) or b"{}")
        except ValueError:
            raise ApiError(400, "Invalid JSON") from None
        if not isinstance(body, dict):
            raise ApiError(400, "Expected a JSON object")
        return body

    def _static(self, path: str) -> None:
        root = self.server.dist
        rel = unquote(path).lstrip("/")
        target = (root / rel).resolve() if rel else root / "index.html"
        if not target.is_relative_to(root):
            raise ApiError(404, "Not found")
        if not target.is_file():
            if "." in rel.rsplit("/", 1)[-1]:
                raise ApiError(404, "Not found")  # a missing asset, not a page route
            target = root / "index.html"  # client-side routes (/triage, /jobs?job=1)
        immutable = target.parent == root / "assets"
        ctype = CONTENT_TYPES.get(target.suffix.lower(), "application/octet-stream")
        self._send(200, target.read_bytes(), ctype, cache="public, max-age=31536000, immutable" if immutable else "no-cache")

    # ---- responses ----
    def _json(self, status: int, obj: Any) -> None:
        body = json.dumps(obj, ensure_ascii=False, default=str).encode("utf-8")
        self._send(status, body, "application/json; charset=utf-8", cache="no-store")

    def _send(self, status: int, body: bytes, ctype: str, cache: str = "no-store") -> None:
        self.send_response(status)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", cache)
        self.send_header("Content-Security-Policy", csp(self.server.mode))
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("Permissions-Policy", "camera=(), microphone=(), geolocation=(), payment=()")
        self.send_header("Cross-Origin-Opener-Policy", "same-origin")
        self.end_headers()
        self.wfile.write(body)
