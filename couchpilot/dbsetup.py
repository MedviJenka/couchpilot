"""`couchpilot db setup`: the one-time Supabase setup.

It runs SQL with admin rights in one of two ways, never saved anywhere by this code:
  - SUPABASE_ACCESS_TOKEN in .env (Supabase > Account > Access Tokens): the Supabase Management API runs the SQL;
  - otherwise the database admin (postgres) password, typed once.

Then it:
  1. applies the migrations in supabase/migrations that Supabase has not recorded yet, recording them in the same
     table the Supabase CLI uses (so a later `supabase db push` sees them as applied); every migration is idempotent;
  2. gives the jobhunter_app login the SUPABASE_DB_PASSWORD from .env, when that login does not work yet;
  3. makes USER_EMAIL the dashboard owner.

Each step is one multi-statement query, which Postgres runs as a single transaction: all of it or nothing.
"""

from __future__ import annotations

import re
from collections.abc import Callable, Iterator
from pathlib import Path
from typing import Any
from urllib.parse import quote, unquote, urlsplit, urlunsplit

from .config import ROOT

MIGRATIONS = ROOT / "supabase" / "migrations"
ADMIN_ROLE = "postgres"
MANAGEMENT_API = "https://api.supabase.com"

# Runs one (possibly multi-statement) SQL text and returns the rows of the last statement as tuples.
Query = Callable[[str], list[tuple]]


class SetupError(Exception):
    """A setup step failed; the message is meant for the user."""


def literal(value: str) -> str:
    """A Postgres string literal (standard_conforming_strings is on in Supabase, so only ' needs doubling)."""
    if "\x00" in value:
        raise SetupError("Text with a NUL character cannot go into the database.")
    return "'" + value.replace("'", "''") + "'"


def project_ref(supabase_url: str) -> str:
    """The project ref from SUPABASE_URL (https://<ref>.supabase.co)."""
    host = urlsplit(supabase_url.strip()).hostname or ""
    m = re.fullmatch(r"([a-z0-9]{20})\.supabase\.co", host)
    if not m:
        raise SetupError(f"SUPABASE_URL in .env does not look like https://<project-ref>.supabase.co: {supabase_url!r}")
    return m[1]


# ---- the two ways to run admin SQL ----------------------------------------------------------------------------------
def api_query(token: str, ref: str, client: Any = None) -> Query:
    """Admin SQL through the Supabase Management API (POST /v1/projects/{ref}/database/query)."""
    import httpx

    http = client or httpx.Client(base_url=MANAGEMENT_API, timeout=60)

    def run(sql: str) -> list[tuple]:
        r = http.post(
            f"/v1/projects/{ref}/database/query",
            headers={"Authorization": f"Bearer {token}"},
            json={"query": sql},
        )
        if r.status_code in (401, 403):
            raise SetupError(
                "Supabase refused SUPABASE_ACCESS_TOKEN (wrong, expired, or no access to this project). "
                "Create a new one in Supabase > Account > Access Tokens."
            )
        if r.status_code == 404:
            raise SetupError(f"Supabase project {ref} was not found for this access token. Check SUPABASE_URL in .env.")
        if r.status_code >= 400:
            try:
                detail = r.json().get("message") or r.text
            except ValueError:
                detail = r.text
            raise SetupError(f"Supabase could not run the SQL ({r.status_code}): {str(detail).strip()[:400]}")
        rows = r.json()
        return [tuple(row.values()) for row in rows] if isinstance(rows, list) else []

    return run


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


def pg_query(raw: Any) -> Query:
    """Admin SQL on a psycopg connection (autocommit, so each multi-statement text is its own transaction)."""

    def run(sql: str) -> list[tuple]:
        with raw.cursor() as cur:
            cur.execute(sql)  # no parameters: psycopg sends the text as written, % and ? included
            rows = cur.fetchall() if cur.description else []
            while cur.nextset():  # a multi-statement text: keep the last result, as the Management API does
                if cur.description:
                    rows = cur.fetchall()
            return rows

    return run


# ---- the steps ------------------------------------------------------------------------------------------------------
def migration_files(folder: Path = MIGRATIONS) -> list[tuple[str, str, Path]]:
    """(version, name, path) in order, from files named <version>_<name>.sql, as the Supabase CLI reads them."""
    out = []
    for path in sorted(folder.glob("*.sql")):
        version, _, name = path.stem.partition("_")
        if version.isdigit():
            out.append((version, name, path))
    return out


HISTORY = """CREATE SCHEMA IF NOT EXISTS supabase_migrations;
CREATE TABLE IF NOT EXISTS supabase_migrations.schema_migrations (version text NOT NULL PRIMARY KEY);
ALTER TABLE supabase_migrations.schema_migrations ADD COLUMN IF NOT EXISTS statements text[];
ALTER TABLE supabase_migrations.schema_migrations ADD COLUMN IF NOT EXISTS name text;
SELECT version FROM supabase_migrations.schema_migrations"""


def apply_migrations(q: Query, files: list[tuple[str, str, Path]] | None = None) -> Iterator[str]:
    """Apply the unrecorded migrations, each together with its history row in one transaction."""
    files = migration_files() if files is None else files
    done = {str(row[0]) for row in q(HISTORY)}
    todo = [f for f in files if f[0] not in done]
    if not todo:
        yield "Tables: up to date"
        return
    for version, name, path in todo:
        sql = path.read_text(encoding="utf-8")
        record = (
            "INSERT INTO supabase_migrations.schema_migrations (version, name, statements) "
            f"VALUES ({literal(version)}, {literal(name)}, ARRAY[{literal(sql)}])"
        )
        q(f"{sql}\n;\n{record}")  # the lone ; also ends a last statement written without one
        yield f"Applied {path.name}"


def set_app_password(q: Query, password: str) -> None:
    q(f"ALTER ROLE jobhunter_app WITH LOGIN PASSWORD {literal(password)}")


def set_owner(q: Query, email: str) -> str | None:
    rows = q(f"SELECT couchpilot.set_owner({literal(email)})")
    return rows[0][0] if rows else None


def run(
    q: Query,
    app_password: str | None,
    email: str | None,
    app_login_ok: Callable[[], bool],
) -> Iterator[str]:
    """The whole setup, with admin SQL from `q`; `app_login_ok` tries the jobhunter_app login."""
    yield from apply_migrations(q)
    if app_password and not app_login_ok():
        set_app_password(q, app_password)
        yield "App login: jobhunter_app now uses SUPABASE_DB_PASSWORD from .env"
    else:
        yield "App login: works"
    if email:
        previous = set_owner(q, email)
        changed = f" (was {previous})" if previous and previous != email else ""
        yield f"Dashboard owner: {email}{changed}"
    else:
        yield "Dashboard owner: skipped, USER_EMAIL is not set in .env"
