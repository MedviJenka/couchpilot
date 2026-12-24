"""`couchpilot init` (first-time setup) and `couchpilot doctor` (is everything in place?).

init only ever creates files that do not exist yet. It never reads, prints or rewrites an existing .env.
"""

from __future__ import annotations

import contextlib
import json
import os
import re
import shutil
import subprocess
from dataclasses import dataclass
from pathlib import Path
from typing import Literal

from . import config, server, supabase_cli, sync
from .config import ConfigError, Settings
from .sources import ats, techmap

EXAMPLES = ("profile", "roles", "exclusions", "answers")


# ---- init ---------------------------------------------------------------------------------------------
@dataclass(frozen=True)
class Identity:
    full_name: str = ""
    phone: str = ""
    city: str = ""
    country: str = "Israel"
    country_code: str = "IL"
    github_user: str = ""
    email: str = ""

    @property
    def israel(self) -> bool:
        return self.country_code.upper() == "IL" or self.country.strip().lower() == "israel"


def _q(value: str | None) -> str:
    """A YAML scalar: null when empty, otherwise a double-quoted string (JSON strings are valid YAML)."""
    return json.dumps(value, ensure_ascii=False) if value else "null"


def _set(text: str, key: str, value: str, *, after: str = "") -> str:
    """Replace the value of the first `  key: ...` line (after the line matching `after`), keeping its comment."""
    start = re.search(after, text, re.M).end() if after else 0
    rx = re.compile(rf"^(\s+{re.escape(key)}:)[ \t]*(.*?)([ \t]+#.*)?$", re.M)
    m = rx.search(text, start)
    if not m:
        return text
    return text[: m.start()] + f"{m.group(1)} {value}{m.group(3) or ''}" + text[m.end():]


def render_profile(example: str, who: Identity) -> str:
    text = example
    if who.full_name:
        text = _set(text, "full_name", _q(who.full_name))
    if who.phone:
        text = _set(text, "phone", _q(who.phone))
    if who.city:
        text = _set(text, "home_city", _q(who.city))
    if who.github_user:
        text = _set(text, "user", _q(who.github_user), after=r"^github:")
    text = _set(text, "country", _q(who.country), after=r"^location:")
    text = _set(text, "country_codes", f"[{who.country_code.upper()}]" if who.country_code else "[]", after=r"^location:")
    if who.city:
        text = _set(text, "preferred_places", f"[{_q(who.city)}]", after=r"^location:")
    if not who.israel:
        text = _set(text, "preset", "null", after=r"^location:")
        text = _set(text, "enabled", "false", after=r"^  techmap:")
        # The example's Facebook groups are Israeli job groups.
        text = _ISRAELI_FACEBOOK_GROUPS.sub(lambda m: f"{m[1]} []{m[2] or ''}{m[3]}", text)
    return text


# `    groups:  # comment` followed by its `      - "..."` lines, under sources.facebook in profile.example.yaml.
_ISRAELI_FACEBOOK_GROUPS = re.compile(r"^(    groups:)([ \t]*#[^\r\n]*)?(\r?\n)(?:      - [^\n]*\n)+", re.M)


def render_answers(example: str, who: Identity) -> str:
    text = example
    first, _, last = who.full_name.strip().partition(" ")
    for key, value in (
        ("first_name", first), ("last_name", last), ("full_name", who.full_name), ("phone", who.phone),
        ("city", who.city), ("country", who.country),
    ):
        if value:
            text = _set(text, key, _q(value), after=r"^identity:")
    if who.github_user:
        text = _set(text, "github", _q(f"https://github.com/{who.github_user}"), after=r"^links:")
    return text


VITE_DEV_PORT = 5173


def dashboard_origins() -> str:
    """The local dashboard's origins, semicolon-separated as @playwright/mcp --blocked-origins expects."""
    ports = (int(os.environ.get("COUCHPILOT_PORT") or server.DEFAULT_PORT), VITE_DEV_PORT)
    return ";".join(f"http://{host}:{port}" for port in ports for host in ("127.0.0.1", "localhost", "[::1]"))


BROWSER_MCP = "@browsermcp/mcp@2.5.0"


def mcp_config(root: Path, windows: bool | None = None) -> dict:
    """The two browsers, with absolute paths for this machine.

    - playwright: its own Chrome with a persistent profile and the screenshot folder (/cpilot:scan, /cpilot:apply,
      /cpilot:message-recruiters). It may not open the local dashboard: its Config page could edit exclusions.yaml.
    - browsermcp: the user's own Chrome, through the Browser MCP extension (/cpilot:facebook). It does nothing until
      the user clicks Connect in the extension.
    """
    windows = os.name == "nt" if windows is None else windows
    args = ["-y", "@playwright/mcp@0.0.86", "--browser", "chrome",
            "--user-data-dir", (root / ".browser-profile").as_posix(),
            "--output-dir", (root / "data" / "screens").as_posix(),
            "--blocked-origins", dashboard_origins()]

    def npx(a: list[str]) -> tuple[str, list[str]]:
        return ("cmd", ["/c", "npx", *a]) if windows else ("npx", a)

    command, args = npx(args)
    bcommand, bargs = npx(["-y", BROWSER_MCP])
    return {"mcpServers": {
        "playwright": {"type": "stdio", "command": command, "args": args, "env": {}},
        "browsermcp": {"type": "stdio", "command": bcommand, "args": bargs, "env": {}},
    }}


def env_template(email: str) -> str:
    return (
        "# Couchpilot settings. Git-ignored: never commit this file. See README.md for every key.\n"
        "# The one email the system uses: form answers, profile contact, the Gmail mailbox, the dashboard owner.\n"
        f"USER_EMAIL={email}\n"
        "# local = SQLite file data/jobs.db (no setup). remote = Supabase Postgres (see README, 'Supabase').\n"
        "DB_MODE=local\n"
    )


def init(root: Path, who: Identity) -> list[tuple[str, str]]:
    """Create the user's files. Returns (path, what happened) for each one; existing files are left alone."""
    done: list[tuple[str, str]] = []
    cfg = root / "config"
    for name in EXAMPLES:
        dest, example = cfg / f"{name}.yaml", cfg / f"{name}.example.yaml"
        rel = f"config/{name}.yaml"
        if dest.exists():
            done.append((rel, "kept (already exists)"))
            continue
        text = example.read_text(encoding="utf-8")
        if name == "profile":
            text = render_profile(text, who)
        elif name == "answers":
            text = render_answers(text, who)
        dest.write_text(text, encoding="utf-8", newline="\n")
        done.append((rel, "created"))

    env = root / ".env"
    if env.exists():
        done.append((".env", "kept (already exists; not read)"))
    else:
        env.write_text(env_template(who.email), encoding="utf-8", newline="\n")
        done.append((".env", "created (DB_MODE=local)"))

    mcp = root / ".mcp.json"
    if mcp.exists():
        done.append((".mcp.json", "kept (already exists)"))
    else:
        mcp.write_text(json.dumps(mcp_config(root), indent=2) + "\n", encoding="utf-8", newline="\n")
        done.append((".mcp.json", "created (Playwright MCP, Browser MCP)"))

    for d in ("cvs", "data"):
        (root / d).mkdir(exist_ok=True)
    return done


# ---- doctor -------------------------------------------------------------------------------------------
Status = Literal["ok", "warn", "missing"]


@dataclass(frozen=True)
class Check:
    status: Status
    item: str
    detail: str = ""


def _which(name: str) -> str | None:
    return shutil.which(name) or (shutil.which(f"{name}.cmd") if os.name == "nt" else None)


def check_tools() -> list[Check]:
    out = []
    for tool, why in (
        ("uv", "runs the CLI"), ("git", "techmap sync"), ("npx", "Playwright MCP (Node 18+)"),
        ("claude", "Claude Code runs /cpilot:scan and /cpilot:apply"), ("gh", "`profile build` reads your GitHub repos"),
    ):
        out.append(Check("ok", tool) if _which(tool) else Check("missing", tool, f"not on PATH ({why})"))
    if _which("gh"):
        try:
            logged_in = subprocess.run(["gh", "auth", "status"], capture_output=True, timeout=20).returncode == 0
        except (subprocess.SubprocessError, OSError):
            logged_in = False
        if not logged_in:
            out.append(Check("warn", "gh auth", "not logged in: run `gh auth login` (needs the repo scope for private repos)"))
    return out


def check_config_files(root: Path) -> list[Check]:
    out = []
    for name in EXAMPLES:
        path = root / "config" / f"{name}.yaml"
        out.append(Check("ok", f"config/{name}.yaml") if path.exists()
                   else Check("missing", f"config/{name}.yaml", "run `uv run couchpilot init`"))
    return out


def check_settings(s: Settings) -> list[Check]:
    """CV files, family -> CV mapping, job sources and location."""
    out = []
    cvs = s.cv_variants
    if not cvs:
        out.append(Check("missing", "cvs", "profile.yaml has no `cvs:` entries"))
    for variant, rel in cvs.items():
        try:
            path = s.cv_path(variant)
        except ConfigError as e:
            out.append(Check("missing", f"CV {variant}", str(e)))
            continue
        out.append(Check("ok", f"CV {variant}", rel) if path.exists() else Check("missing", f"CV {variant}", f"{rel} not found"))
    for family, spec in s.families.items():
        cv = (spec or {}).get("cv")
        if cv not in cvs:
            out.append(Check("missing", f"family {family}", f"cv '{cv}' is not in profile.yaml `cvs` ({', '.join(cvs) or 'none'})"))
    known = set(s.families)
    for rule in s.roles.get("rules", []):
        if rule.get("family") not in known:
            out.append(Check("missing", "roles.yaml rules", f"rule family '{rule.get('family')}' is not in `families`"))
    location = s.profile.get("location")
    try:
        ats.locale_from(location)
        out.append(Check("ok", "location", ats.country_name(location) or "remote only"))
    except ValueError as e:
        out.append(Check("missing", "location", str(e)))
    boards = ats.board_companies((s.profile.get("sources") or {}).get("boards"))
    if techmap.enabled(s) or boards:
        srcs = (["techmap"] if techmap.enabled(s) else []) + ([f"{len(boards)} company boards"] if boards else [])
        out.append(Check("ok", "job sources", ", ".join(srcs)))
    else:
        out.append(Check("missing", "job sources", "techmap is off and `sources.boards` is empty in profile.yaml"))
    auto = s.profile.get("auto_apply") or {}
    out.append(Check("ok", "auto-apply", f"on at fit >= {auto.get('min_fit', 85)}" if auto.get("enabled") else "off (you approve every job)"))
    return out


def check_runtime(root: Path, s: Settings | None) -> list[Check]:
    out = []
    try:
        email = config.user_email()
        out.append(Check("ok", "USER_EMAIL", email) if email else Check("missing", "USER_EMAIL", "add USER_EMAIL=you@example.com to .env"))
    except ConfigError as e:
        out.append(Check("missing", "USER_EMAIL", str(e)))
    try:
        mode = config.db_mode()
        target = config.database_target()
    except ConfigError as e:
        out.append(Check("missing", "database", str(e)))
    else:
        if isinstance(target, Path):
            problem = sync.local_store_problem(target)
            out.append(Check("missing", "database", problem) if problem else Check("ok", "database", f"local SQLite ({target.name})"))
        else:
            try:
                supabase_cli.connect_app().close()
                out.append(Check("ok", "database", f"Supabase project {target} (remote), signed in through the Supabase CLI"))
            except ConfigError as e:
                out.append(Check("missing", "database", f"{mode}: {e}"))
    data_dir = s.data_dir if s else root / "data"
    out.append(Check("ok", "data/profile.md") if (data_dir / "profile.md").exists()
               else Check("missing", "data/profile.md", "run `uv run couchpilot profile build` after adding your CVs"))
    out.append(check_mcp(root / ".mcp.json"))
    return out


def check_mcp(path: Path) -> Check:
    if not path.exists():
        return Check("missing", ".mcp.json", "run `uv run couchpilot init` (writes the Playwright MCP config)")
    # init never rewrites an existing file, so older installs keep a browser that can reach the dashboard.
    if "--blocked-origins" not in path.read_text(encoding="utf-8"):
        return Check("warn", ".mcp.json", "the browser can open the local dashboard (no --blocked-origins): "
                     "delete .mcp.json and run `uv run couchpilot init` again")
    return Check("ok", ".mcp.json")


def check_remote(root: Path) -> list[Check]:
    """Supabase settings the database connection alone does not reveal (remote mode only)."""
    import httpx

    url = os.environ.get("SUPABASE_URL", "").strip().rstrip("/")
    out = []
    cli = supabase_cli.executable()
    out.append(Check("ok", "supabase CLI", "signs in to Supabase; no database password") if cli
               else Check("missing", "supabase CLI", supabase_cli.INSTALL_HINT))
    if not config.pooler_base():
        out.append(Check("missing", "Supabase pooler URL", "run `supabase link --project-ref <ref>` once, or set "
                         "`database.pooler_url` in config/profile.yaml"))
    if old := [k for k in config.OBSOLETE_SUPABASE_ENV if os.environ.get(k)]:
        out.append(Check("warn", "old Supabase password settings", f"{', '.join(old)} no longer used (the Supabase CLI "
                         "login replaced them): delete those lines from .env"))
    try:
        r = httpx.get(f"{url}/auth/v1/settings", headers={"apikey": os.environ.get("SUPABASE_PUBLISHABLE_KEY", "").strip()},
                      timeout=10)
        r.raise_for_status()
        auth = r.json()
    except (httpx.HTTPError, ValueError) as e:
        out.append(Check("warn", "Supabase Auth", f"cannot read {url}/auth/v1/settings ({type(e).__name__})"))
    else:
        # is_owner trusts email_confirmed_at: open, auto-confirmed sign-ups let anyone claim USER_EMAIL.
        if not auth.get("disable_signup") and auth.get("mailer_autoconfirm"):
            out.append(Check("missing", "Supabase Auth", "sign-ups are open and emails are auto-confirmed, so anyone can "
                             "sign up as USER_EMAIL and read the pipeline: turn on \"Confirm email\" or disable sign-ups "
                             "(Authentication > Sign In / Providers)"))
        else:
            out.append(Check("ok", "Supabase Auth", "sign-ups need email confirmation or are disabled"))
    out.append(Check("ok", "Supabase TLS", "certificate verified") if (root / "config" / "supabase-ca.crt").exists()
               else Check("warn", "Supabase TLS", "config/supabase-ca.crt is missing: sslmode=require does not verify "
                          "the server certificate (download it from Project Settings > Database)"))
    return out


def _remote() -> bool:
    try:
        return config.db_mode() == "remote" and bool(os.environ.get("SUPABASE_URL", "").strip())
    except ConfigError:
        return False


def doctor(root: Path) -> list[Check]:
    checks = check_tools() + check_config_files(root)
    s = None
    with contextlib.suppress(ConfigError):  # a missing file is already reported by check_config_files
        s = config.load_settings(root / "config", root)
    if s is not None:
        checks += check_settings(s)
    checks += check_runtime(root, s)
    return checks + check_remote(root) if _remote() else checks
