"""`jobhunter db setup`: the one-time Supabase setup, done with the admin password the user types once (never saved).

It does what used to take three manual steps:
  1. applies the migrations in supabase/migrations that Supabase has not recorded yet, recording them in the same
     table the Supabase CLI uses (so a later `supabase db push` sees them as applied); every migration is idempotent;
  2. gives the jobhunter_app login the SUPABASE_DB_PASSWORD from .env, when that login does not work yet;
  3. makes USER_EMAIL the dashboard owner.
"""

from __future__ import annotations

from collections.abc import Callable, Iterator
from pathlib import Path
from typing import Any
from urllib.parse import quote, unquote, urlsplit, urlunsplit

from .config import ROOT

MIGRATIONS = ROOT / "supabase" / "migrations"
ADMIN_ROLE = "postgres"


def admin_url(app_url: str, password: str) -> str:
    """The app's Supabase URL with the admin login instead: `postgres`, or `postgres.<ref>` on the pooler."""
    parts = urlsplit(app_url)
    user = unquote(parts.username or "")
    ref = user.partition(".")[2]
    admin = f"{ADMIN_ROLE}.{ref}" if ref else ADMIN_ROLE
    host = parts.hostname or ""
    if ":" in host:
        host = f"[{host}]"
    netloc = f"{quote(admin, safe='')}:{quote(password, safe='')}@{host}" + (f":{parts.port}" if parts.port else "")
    return urlunsplit((parts.scheme, netloc, parts.path, parts.query, parts.fragment))


def migration_files(folder: Path = MIGRATIONS) -> list[tuple[str, str, Path]]:
    """(version, name, path) in order, from files named <version>_<name>.sql, as the Supabase CLI reads them."""
    out = []
    for path in sorted(folder.glob("*.sql")):
        version, _, name = path.stem.partition("_")
        if version.isdigit():
            out.append((version, name, path))
    return out


def _applied(cur) -> set[str]:
    cur.execute("CREATE SCHEMA IF NOT EXISTS supabase_migrations")
    cur.execute("CREATE TABLE IF NOT EXISTS supabase_migrations.schema_migrations (version text NOT NULL PRIMARY KEY)")
    cur.execute("ALTER TABLE supabase_migrations.schema_migrations ADD COLUMN IF NOT EXISTS statements text[]")
    cur.execute("ALTER TABLE supabase_migrations.schema_migrations ADD COLUMN IF NOT EXISTS name text")
    cur.execute("SELECT version FROM supabase_migrations.schema_migrations")
    return {row[0] for row in cur.fetchall()}


def apply_migrations(raw: Any, files: list[tuple[str, str, Path]] | None = None) -> Iterator[str]:
    """Apply the unrecorded migrations, each in its own transaction, on a psycopg connection logged in as admin."""
    files = migration_files() if files is None else files
    with raw.transaction(), raw.cursor() as cur:
        done = _applied(cur)
    todo = [f for f in files if f[0] not in done]
    if not todo:
        yield "Tables: up to date"
        return
    for version, name, path in todo:
        sql = path.read_text(encoding="utf-8")
        with raw.transaction(), raw.cursor() as cur:
            cur.execute(sql)  # no parameters: psycopg sends the whole file, % and ? included, as written
            cur.execute(
                "INSERT INTO supabase_migrations.schema_migrations (version, name, statements) VALUES (%s, %s, %s)",
                (version, name, [sql]),
            )
        yield f"Applied {path.name}"


def set_app_password(raw: Any, password: str) -> None:
    """Give jobhunter_app the password from .env (ALTER ROLE cannot take a bind parameter, so quote it as a literal)."""
    from psycopg import sql

    with raw.transaction(), raw.cursor() as cur:
        cur.execute(sql.SQL("ALTER ROLE jobhunter_app WITH LOGIN PASSWORD {}").format(sql.Literal(password)))


def set_owner(raw: Any, email: str) -> str | None:
    with raw.transaction(), raw.cursor() as cur:
        cur.execute("SELECT couchpilot.set_owner(%s)", (email,))
        return cur.fetchone()[0]


def run(
    connect: Callable[[str], Any],
    app_url: str,
    admin_password: str,
    app_password: str | None,
    email: str | None,
    app_login_ok: Callable[[], bool],
) -> Iterator[str]:
    """The whole setup. `connect` opens a psycopg connection; `app_login_ok` tries the jobhunter_app login."""
    raw = connect(admin_url(app_url, admin_password))
    try:
        yield from apply_migrations(raw)
        if app_password and not app_login_ok():
            set_app_password(raw, app_password)
            yield "App login: jobhunter_app now uses SUPABASE_DB_PASSWORD from .env"
        else:
            yield "App login: works"
        if email:
            previous = set_owner(raw, email)
            changed = f" (was {previous})" if previous and previous != email else ""
            yield f"Dashboard owner: {email}{changed}"
        else:
            yield "Dashboard owner: skipped, USER_EMAIL is not set in .env"
    finally:
        raw.close()
