from __future__ import annotations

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


@dataclass(frozen=True)
class Settings:
    profile: dict[str, Any]
    roles: dict[str, Any]
    exclusions: dict[str, Any]
    root: Path = field(default=ROOT)

    @property
    def limits(self) -> dict[str, Any]:
        return self.profile.get("limits", {})

    @property
    def scoring(self) -> dict[str, Any]:
        return self.profile.get("scoring", {})

    @property
    def cv_variants(self) -> dict[str, str]:
        return self.profile.get("cvs", {})

    def cv_path(self, variant: str) -> Path:
        return (self.root / self.cv_variants[variant]).resolve()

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
    """Whether .env holds Supabase database credentials (without connecting)."""
    return bool(os.environ.get("SUPABASE_DB_URL") or os.environ.get("SUPABASE_DB_PASSWORD"))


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
    """Where state lives: the local SQLite file (DB_MODE=local) or Supabase Postgres (DB_MODE=remote, the default).

    There is deliberately no silent fallback between them: two stores would mean two lists of sent CVs.
    """
    return db_path() if db_mode() == "local" else remote_db_url()


def remote_db_url() -> str:
    """The Supabase Postgres URL for jobhunter_app, whatever DB_MODE says (used by `db pull` too)."""
    if url := os.environ.get("SUPABASE_DB_URL"):
        return url
    password = os.environ.get("SUPABASE_DB_PASSWORD")
    profile_file = CONFIG_DIR / "profile.yaml"  # only the pooler URL is needed; the rest of the config may be absent
    base = ((load_yaml(profile_file) if profile_file.exists() else {}).get("database") or {}).get("pooler_url")
    pooler_file = ROOT / "supabase" / ".temp" / "pooler-url"  # written by `supabase link`
    if not base and pooler_file.exists():
        base = pooler_file.read_text(encoding="utf-8").strip()
    if password and base:
        from urllib.parse import quote

        scheme, _, rest = base.partition("://")
        user, _, host = rest.partition("@")
        if app_user := os.environ.get("SUPABASE_DB_USER"):  # pooler logins are "<role>.<project ref>"
            user = f"{app_user}.{user.partition('.')[2]}" if "." in user else app_user
        ca = CONFIG_DIR / "supabase-ca.crt"  # Dashboard > Database > SSL configuration > Download certificate
        tls = f"sslmode=verify-full&sslrootcert={quote(str(ca))}" if ca.exists() else "sslmode=require"
        return f"{scheme}://{user}:{quote(password, safe='')}@{host}?{tls}"
    raise DatabaseNotConfigured(
        "Supabase database is not configured. Add SUPABASE_DB_PASSWORD=<database password> to .env "
        "(Supabase dashboard > Project Settings > Database), or a full SUPABASE_DB_URL. "
        "To keep state in a local SQLite file instead, set DB_MODE=local."
    )
