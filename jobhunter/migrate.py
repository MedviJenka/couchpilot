"""Copy a local SQLite file (default data/jobs.db) into Supabase over the REST API (secret key from .env).

Rows keep their ids, so job numbers in digests and screenshots stay valid. By default only rows missing in Supabase
are inserted and nothing is overwritten (the first migration, when the local file was stale). With `overwrite`, local
rows replace the Supabase rows with the same id: use it when switching back from DB_MODE=local to DB_MODE=remote.
Nothing is ever deleted in Supabase.
"""

from __future__ import annotations

import os
import sqlite3
from collections.abc import Iterator
from pathlib import Path

import httpx

from .db import TABLES

BATCH = 250


def _client() -> httpx.Client:
    url, key = os.environ.get("SUPABASE_URL"), os.environ.get("SUPABASE_SECRET_KEY")
    if not url or not key:
        raise SystemExit("SUPABASE_URL and SUPABASE_SECRET_KEY must be set in .env")
    return httpx.Client(
        base_url=url.rstrip("/") + "/rest/v1",
        headers={"apikey": key, "Authorization": f"Bearer {key}", "Content-Type": "application/json"},
        timeout=120,
    )


def copy_sqlite_to_supabase(sqlite_file: Path, overwrite: bool = False) -> Iterator[str]:
    if not sqlite_file.exists():
        raise SystemExit(f"{sqlite_file} not found")
    src = sqlite3.connect(sqlite_file)
    src.row_factory = sqlite3.Row
    resolution = "merge-duplicates" if overwrite else "ignore-duplicates"
    with _client() as api:
        for table, pk in TABLES:
            rows = [dict(r) for r in src.execute(f"SELECT * FROM {table} ORDER BY {pk}")]
            for i in range(0, len(rows), BATCH):
                resp = api.post(
                    f"/{table}",
                    params={"on_conflict": pk},
                    json=rows[i : i + BATCH],
                    headers={"Prefer": f"resolution={resolution},return=minimal"},
                )
                if resp.status_code >= 300:
                    raise SystemExit(f"{table} rows {i}-{i + BATCH}: HTTP {resp.status_code} {resp.text[:500]}")
            remote = api.get(f"/{table}", params={"select": pk}, headers={"Prefer": "count=exact", "Range": "0-0"})
            total = remote.headers.get("content-range", "?/?").split("/")[-1]
            verb = "upserted" if overwrite else "copied"
            yield f"{table}: {verb} {len(rows)} local rows; Supabase now has {total}"
    src.close()
    yield (
        "Next: advance the id sequences so new rows don't collide (run once):\n"
        "  supabase db query --remote --yes -f supabase/sql/reset_sequences.sql"
    )
