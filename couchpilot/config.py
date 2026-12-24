from __future__ import annotations

import contextlib
import os
import re
from dataclasses import dataclass, field
from functools import lru_cache
from pathlib import Path
from typing import Any, Literal

import yaml


def _env(name: str) -> str:
    """COUCHPILOT_<name>, or the pre-rename JOBHUNTER_<name> that older .env files may still set."""
    return os.environ.get(f"COUCHPILOT_{name}") or os.environ.get(f"JOBHUNTER_{name}") or ""


ROOT = Path(_env("ROOT") or Path(__file__).resolve().parents[1])
CONFIG_DIR = ROOT / "config"
DATA_DIR = ROOT / "data"


def load_dotenv(path: Path = ROOT / ".env") -> None:
    """Minimal .env reader: KEY=VALUE lines; real environment variables win."""
    if not path.exists():
        return
    for line in path.read_text(encoding="utf-8-sig").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, _, value = line.partition("=")
        os.environ.setdefault(key.strip(), value.strip().strip('"').strip("'"))


load_dotenv()


def load_yaml(path: Path) -> dict[str, Any]:
    with open(path, encoding="utf-8") as f:
        return yaml.safe_load(f) or {}


class ConfigError(RuntimeError):
    """A missing or invalid setting in .env / config/*.yaml."""


# CLAUDE.md guardrail 7 ("Pace and caps"): profile.yaml may lower these, never raise them.
GUARDRAIL_CAPS = {
    "linkedin_page_views_per_run": 40,
    "apply_per_run": 15,
    "max_apps_per_company_30d": 2,
    "facebook_page_views_per_day": 30,
    "facebook_group_joins_per_day": 3,
}
MIN_PAGE_WAIT_SECONDS = 8  # between two LinkedIn pages, and between two Facebook pages
MIN_LINKEDIN_WAIT_SECONDS = MIN_PAGE_WAIT_SECONDS
CV_SUFFIXES = (".pdf", ".docx")


def _clamp_int(value: Any, cap: int) -> int:
    try:
        n = int(value)
    except (TypeError, ValueError):
        return cap
    return max(0, min(n, cap))


def _wait_range(value: Any) -> list[float]:
    lo, hi = MIN_LINKEDIN_WAIT_SECONDS, 20.0
    if isinstance(value, list | tuple) and len(value) == 2:
        with contextlib.suppress(TypeError, ValueError):
            lo, hi = float(value[0]), float(value[1])
    lo = max(lo, MIN_LINKEDIN_WAIT_SECONDS)
    return [lo, max(hi, lo)]


@dataclass(frozen=True)
class Settings:
    profile: dict[str, Any]
    roles: dict[str, Any]
    exclusions: dict[str, Any]
    root: Path = field(default=ROOT)

    @property
    def limits(self) -> dict[str, Any]:
        """profile.yaml `limits` with the guardrail caps always present and never above GUARDRAIL_CAPS."""
        raw = self.profile.get("limits") or {}
        out = dict(raw) if isinstance(raw, dict) else {}
        for key, cap in GUARDRAIL_CAPS.items():
            out[key] = _clamp_int(out.get(key, cap), cap)
        out["linkedin_wait_seconds"] = _wait_range(out.get("linkedin_wait_seconds"))
        return out

    @property
    def scoring(self) -> dict[str, Any]:
        return self.profile.get("scoring", {})

    @property
    def cv_variants(self) -> dict[str, str]:
        return self.profile.get("cvs", {})

    def cv_path(self, variant: str) -> Path:
        """The CV file; it must be a .pdf/.docx inside <root>/cvs so a bad config can never upload another file."""
        path = (self.root / self.cv_variants[variant]).resolve()
        if not path.is_relative_to((self.root / "cvs").resolve()) or path.suffix.lower() not in CV_SUFFIXES:
            raise ConfigError(f"CV {variant!r} is {path}; CVs must be .pdf or .docx files inside cvs/")
        return path

    @property
    def families(self) -> dict[str, dict[str, Any]]:
        return self.roles.get("families", {})

    @property
    def data_dir(self) -> Path:
        return self.root / "data"


CONFIG_FILES = ("profile.yaml", "roles.yaml", "exclusions.yaml", "answers.yaml")


def load_settings(config_dir: Path = CONFIG_DIR, root: Path = ROOT) -> Settings:
    """profile.yaml, roles.yaml and exclusions.yaml. Each is the user's own (git-ignored) copy of the *.example.yaml.

    A missing file is an error, never "no settings": a missing exclusions.yaml must not mean "no excluded companies".
    """
    missing = [name for name in CONFIG_FILES[:3] if not (config_dir / name).exists()]
    if missing:
        raise ConfigError(
            f"Missing {', '.join(f'config/{m}' for m in missing)}. Run `uv run couchpilot init` "
            "(or copy each config/*.example.yaml to the same name without .example and fill it in)."
        )
    return Settings(
        profile=load_yaml(config_dir / "profile.yaml"),
        roles=load_yaml(config_dir / "roles.yaml"),
        exclusions=load_yaml(config_dir / "exclusions.yaml"),
        root=root,
    )


@lru_cache(maxsize=1)
def settings() -> Settings:
    return load_settings()


def db_path() -> Path:
    """The local SQLite file: COUCHPILOT_DB, default data/jobs.db."""
    path = Path(_env("DB") or DATA_DIR / "jobs.db")
    return path if path.is_absolute() else ROOT / path


class DatabaseNotConfigured(ConfigError):
    pass


DbMode = Literal["remote", "local"]


def db_mode() -> DbMode:
    """The store chosen in .env: DB_MODE=remote (Supabase) or DB_MODE=local (SQLite file).

    Without DB_MODE: local when COUCHPILOT_DB is set (throwaway test databases) or when .env has no Supabase
    credentials at all (a new install); otherwise remote. With credentials present the choice is never silent:
    a local file that was never copied from Supabase is refused (see db.py).
    """
    raw = os.environ.get("DB_MODE", "").strip().lower()
    if raw in ("remote", "supabase"):
        return "remote"
    if raw in ("local", "sqlite"):
        return "local"
    if raw:
        raise DatabaseNotConfigured(f"DB_MODE={raw!r} in .env: use DB_MODE=remote (Supabase) or DB_MODE=local (SQLite).")
    if _env("DB") or not supabase_configured():
        return "local"
    return "remote"


def supabase_configured() -> bool:
    """Whether .env names a Supabase project (SUPABASE_URL), without connecting. There is no database password to
    look for: remote mode signs in through the Supabase CLI (supabase_cli.py)."""
    return bool(os.environ.get("SUPABASE_URL", "").strip())


# ---- Supabase project (remote mode) ---------------------------------------------------------------------------------
APP_ROLE = "jobhunter_app"  # the least-privilege login (supabase/migrations/20261203020000_app_role.sql)
LINK_DIR = ROOT / "supabase" / ".temp"  # written by `supabase link`: project-ref, pooler-url
_REF_RE = re.compile(r"[a-z0-9]{20}")
# Left over from the password logins; nothing reads them any more (`couchpilot doctor` says so).
OBSOLETE_SUPABASE_ENV = ("SUPABASE_DB_PASSWORD", "SUPABASE_DB_USER", "SUPABASE_DB_URL")


def ref_from_url(url: str) -> str:
    """The project ref in https://<ref>.supabase.co."""
    from urllib.parse import urlsplit

    host = urlsplit(url.strip()).hostname or ""
    ref, _, rest = host.partition(".")
    if rest != "supabase.co" or not _REF_RE.fullmatch(ref):
        raise ConfigError(f"SUPABASE_URL in .env does not look like https://<project-ref>.supabase.co: {url!r}")
    return ref


def _linked_ref() -> str | None:
    path = LINK_DIR / "project-ref"
    ref = path.read_text(encoding="utf-8").strip() if path.exists() else ""
    return ref if _REF_RE.fullmatch(ref) else None


def supabase_ref() -> str:
    """The Supabase project remote mode uses: the ref in SUPABASE_URL, else the one `supabase link` saved."""
    url = os.environ.get("SUPABASE_URL", "").strip()
    linked = _linked_ref()
    if url:
        ref = ref_from_url(url)
        if linked and linked != ref:
            raise ConfigError(
                f"SUPABASE_URL is project {ref}, but `supabase link` points at {linked}. "
                f"Run `supabase link --project-ref {ref}` (or fix SUPABASE_URL in .env)."
            )
        return ref
    if linked:
        return linked
    raise DatabaseNotConfigured(
        "No Supabase project: add SUPABASE_URL=https://<project-ref>.supabase.co to .env and run "
        "`supabase login` and `supabase link --project-ref <project-ref>` once. "
        "To keep state in a local SQLite file instead, set DB_MODE=local."
    )


def pooler_base() -> str | None:
    """postgresql://postgres.<ref>@<host>:<port>/postgres (no password): `database.pooler_url` in profile.yaml,
    else the session pooler URL `supabase link` wrote."""
    profile_file = CONFIG_DIR / "profile.yaml"  # only the pooler URL is needed; the rest of the config may be absent
    base = ((load_yaml(profile_file) if profile_file.exists() else {}).get("database") or {}).get("pooler_url")
    pooler_file = LINK_DIR / "pooler-url"
    if not base and pooler_file.exists():
        base = pooler_file.read_text(encoding="utf-8")
    return str(base).strip() if base and str(base).strip() else None


def app_db_url(password: str) -> str:
    """The pooler URL that logs in as jobhunter_app with `password` (a one-hour password from supabase_cli.py)."""
    from urllib.parse import quote, urlsplit

    ref = supabase_ref()
    base = pooler_base()
    if not base:
        raise DatabaseNotConfigured(
            f"No Supabase pooler URL: run `supabase link --project-ref {ref}` once (it saves it), or set "
            "`database.pooler_url` in config/profile.yaml (Supabase > Connect > Session pooler)."
        )
    parts = urlsplit(base)
    user = parts.username or ""
    if "." in user and user.partition(".")[2] != ref:  # pooler logins are "<role>.<project ref>"
        raise ConfigError(f"The pooler URL is for project {user.partition('.')[2]}, but SUPABASE_URL is {ref}.")
    host = parts.hostname or ""
    netloc = f"{APP_ROLE}.{ref}:{quote(password, safe='')}@{host}" + (f":{parts.port}" if parts.port else "")
    ca = CONFIG_DIR / "supabase-ca.crt"  # Dashboard > Database > SSL configuration > Download certificate
    tls = f"sslmode=verify-full&sslrootcert={quote(str(ca))}" if ca.exists() else "sslmode=require"
    return f"{parts.scheme}://{netloc}{parts.path or '/postgres'}?{tls}"


def user_email() -> str | None:
    """USER_EMAIL from .env: the one email the system uses (forms, profile contact, dashboard owner)."""
    email = os.environ.get("USER_EMAIL", "").strip().lower()
    if not email:
        return None
    if not re.fullmatch(r"[^@\s]+@[^@\s]+\.[^@\s]+", email):
        raise ConfigError(f"USER_EMAIL in .env is not an email address: {email!r}")
    return email


def load_answers(path: Path = CONFIG_DIR / "answers.yaml") -> tuple[dict[str, Any], list[str]]:
    """config/answers.yaml with identity.email taken from USER_EMAIL. Returns (answers, warnings)."""
    if not path.exists():
        raise FileNotFoundError(f"{path} missing. Copy config/answers.example.yaml and fill it in.")
    answers = load_yaml(path)
    identity = answers.setdefault("identity", {}) or {}
    answers["identity"] = identity
    warnings = []
    email = user_email()
    old = (identity.get("email") or "").strip().lower()
    if email is None:
        warnings.append("USER_EMAIL is not set in .env: identity.email is null, so a required email field means needs_input.")
    elif old and old != email:
        warnings.append(f"config/answers.yaml has identity.email {old}; using USER_EMAIL {email}. Remove the line from answers.yaml.")
    identity["email"] = email
    return answers, warnings


def database_target() -> str | Path:
    """Where state lives: the local SQLite file (DB_MODE=local), or the Supabase project ref (DB_MODE=remote), which
    the CLI reaches through the Supabase CLI login (supabase_cli.connect_app).

    There is deliberately no silent fallback between them: two stores would mean two lists of sent CVs.
    """
    return db_path() if db_mode() == "local" else supabase_ref()
