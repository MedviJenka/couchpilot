"""Moving state between the two stores, and the guard that keeps DB_MODE=local off a stale copy.

Supabase -> local file: `couchpilot db pull` (this module). Local file -> Supabase: `couchpilot migrate-to-supabase`.
The sent-CV list lives in whichever store is active, so switching stores without copying could send a CV twice.
"""

from __future__ import annotations

import os
from collections.abc import Iterator
from datetime import UTC, datetime
from pathlib import Path

from . import db
from .config import supabase_configured


def local_store_problem(path: Path) -> str | None:
    """Why DB_MODE=local must not use this file yet, or None.

    With a Supabase project in .env (SUPABASE_URL), the local file has to be a copy of Supabase (`db pull`) before
    it is used: otherwise the CLI would apply from a list of sent CVs that is missing everything recorded remotely.
    COUCHPILOT_DB without DB_MODE (throwaway test databases) is not checked.
    """
    if os.environ.get("DB_MODE", "").strip().lower() not in ("local", "sqlite"):
        return None
    if not supabase_configured():
        return None  # local-only setup: nothing to copy from
    if path.exists():
        conn = db.connect(path)
        try:
            if db.get_meta(conn, "pulled_at"):
                return None
        finally:
            conn.close()
    return (
        f"DB_MODE=local, but {path} was never copied from Supabase, which holds the list of CVs already sent.\n"
        "Copy it first:  uv run couchpilot db pull --replace\n"
        "Or switch back: DB_MODE=remote in .env."
    )


def has_rows(path: Path) -> bool:
    if not path.exists():
        return False
    conn = db.connect(path)
    try:
        return any(conn.execute(f"SELECT 1 FROM {t} LIMIT 1").fetchone() for t, _ in db.TABLES)
    finally:
        conn.close()


def pull(source, dest: Path, *, replace: bool, origin: str = "supabase") -> Iterator[str]:
    """Copy every row of the four tables from `source` (an open connection) into a fresh SQLite file at `dest`.

    The copy is built next to `dest` and swapped in at the end. An existing `dest` with rows is kept as
    `<name>.<timestamp>.bak` and only replaced with `replace=True`.
    """
    if has_rows(dest) and not replace:
        raise FileExistsError(f"{dest} already has rows. Re-run with --replace (the old file is kept as a .bak).")
    dest.parent.mkdir(parents=True, exist_ok=True)
    stamp = datetime.now(UTC).strftime("%Y%m%dT%H%M%SZ")
    tmp = dest.with_name(f"{dest.name}.{stamp}.partial")
    out = db.connect(tmp)
    try:
        for table, pk in db.TABLES:
            cur = source.execute(f"SELECT * FROM {table} ORDER BY {pk}")
            cols = [c[0] for c in cur.description]
            rows = [tuple(r) for r in cur.fetchall()]
            out.executemany(
                f"INSERT INTO {table} ({', '.join(cols)}) VALUES ({', '.join('?' * len(cols))})",
                rows,
            )
            yield f"{table}: {len(rows)} rows"
        db.set_meta(out, "pulled_from", origin)
        db.set_meta(out, "pulled_at", db.now())
        out.commit()
    except BaseException:
        out.close()
        tmp.unlink(missing_ok=True)
        raise
    out.close()
    backup = dest.with_name(f"{dest.stem}.{stamp}.bak") if dest.exists() else None
    try:
        if backup:
            dest.replace(backup)
        try:
            tmp.replace(dest)
        except OSError:
            if backup:
                backup.replace(dest)
            raise
    except OSError:
        tmp.unlink(missing_ok=True)
        raise
    if backup:
        yield f"previous file kept as {backup}"
    yield f"wrote {dest}"
