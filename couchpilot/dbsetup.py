"""`couchpilot db setup`: the one-time Supabase setup, through the Supabase CLI login (no password).

The admin SQL runs with `supabase db query --remote` (supabase_cli.query), so the CLI's own login is the only
credential: `supabase login` once, or SUPABASE_ACCESS_TOKEN in the environment, which the CLI reads. Then it:
  1. applies the migrations in supabase/migrations that Supabase has not recorded yet, recording them in the same
     table the Supabase CLI uses (so a later `supabase db push` sees them as applied); every migration is idempotent;
  2. copies the limits and excluded companies from config/*.yaml into couchpilot.policy, for the dashboard;
  3. makes USER_EMAIL the dashboard owner;
  4. checks that the jobhunter_app login works: every remote run gives it a new one-hour password through the CLI
     (supabase_cli.connect_app), so there is no password to set or keep.

Each step is one multi-statement query, which Postgres runs as a single transaction: all of it or nothing.
"""

from __future__ import annotations

from collections.abc import Callable, Iterator
from pathlib import Path

from . import policy, supabase_cli
from .config import ROOT, ConfigError, settings
from .supabase_cli import SupabaseCliError as SetupError
from .supabase_cli import literal, scram_verifier

__all__ = ["SetupError", "apply_migrations", "cli_query", "literal", "migration_files", "run", "scram_verifier"]

MIGRATIONS = ROOT / "supabase" / "migrations"

# Runs one (possibly multi-statement) SQL text and returns the rows of the last statement as tuples.
Query = Callable[[str], list[tuple]]


def cli_query(sql: str) -> list[tuple]:
    """Admin SQL through the Supabase CLI (as `postgres`, on the Management API)."""
    return [tuple(row.values()) for row in supabase_cli.query(sql)]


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


def set_owner(q: Query, email: str) -> str | None:
    rows = q(f"SELECT couchpilot.set_owner({literal(email)})")
    return rows[0][0] if rows else None


def run(q: Query, email: str | None, app_login: Callable[[], None]) -> Iterator[str]:
    """The whole setup, with admin SQL from `q`. `app_login` logs in once as jobhunter_app and raises if it can't."""
    yield from apply_migrations(q)
    try:
        q(policy.push_sql(settings()))
        yield "Limits and exclusions: copied from config/*.yaml"
    except ConfigError as e:
        if isinstance(e, SetupError):
            raise
        yield f"Limits and exclusions: skipped, {e}"
    if email:
        previous = set_owner(q, email)
        changed = f" (was {previous})" if previous and previous != email else ""
        yield f"Dashboard owner: {email}{changed}"
    else:
        yield "Dashboard owner: skipped, USER_EMAIL is not set in .env"
    app_login()
    yield (f"App login: works ({supabase_cli.APP_ROLE} gets a new one-hour password through the Supabase CLI on "
           "every run; none is stored)")
