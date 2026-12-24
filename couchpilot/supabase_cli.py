"""Supabase through the Supabase CLI: remote mode keeps no database password anywhere.

The only Supabase sign-in is the CLI's own (`supabase login` once; SUPABASE_ACCESS_TOKEN in the environment works too,
the CLI reads it). On every remote run:

  1. the CLI gives the least-privilege role jobhunter_app a new random password that stops working after LOGIN_TTL
     (`supabase db query --remote`, which runs on the Supabase Management API). Only a SCRAM verifier is sent, so
     the password itself never leaves this process, and the SQL goes through a temporary file, never the command line;
  2. couchpilot logs in with it over the session pooler (couchpilot/db.py), with real transactions.

A new password per run means a second run can replace it between our mint and our login, so a refused login mints
again (connect_app). `couchpilot db setup` runs its admin SQL through query() as well.
"""

from __future__ import annotations

import base64
import contextlib
import hashlib
import hmac
import json
import os
import random
import re
import secrets
import shutil
import subprocess
import tempfile
import time
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

from .config import APP_ROLE, OBSOLETE_SUPABASE_ENV, ROOT, ConfigError, app_db_url, supabase_ref

LOGIN_TTL = timedelta(hours=1)
TIMEOUT_SECONDS = 180
LOGIN_ATTEMPTS = 4
INSTALL_HINT = "Install the Supabase CLI (https://supabase.com/docs/guides/cli), then run `supabase login` once."


class SupabaseCliError(ConfigError):
    """The Supabase CLI is missing or not logged in, or Supabase refused the SQL. The message is for the user."""


# ---- SQL text -------------------------------------------------------------------------------------------------------
def literal(value: str) -> str:
    """A Postgres string literal (standard_conforming_strings is on in Supabase, so only ' needs doubling)."""
    if "\x00" in value:
        raise SupabaseCliError("Text with a NUL character cannot go into the database.")
    return "'" + value.replace("'", "''") + "'"


SCRAM_ITERATIONS = 4096


def _b64(raw: bytes) -> str:
    return base64.b64encode(raw).decode("ascii")


def scram_verifier(password: str, salt: bytes | None = None) -> str:
    """A SCRAM-SHA-256 verifier (RFC 5802/7677) in the form Postgres stores in pg_authid.rolpassword. Postgres keeps
    a verifier as is, so the plaintext never reaches the server, the Management API or their logs."""
    salt = salt or secrets.token_bytes(16)
    salted = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt, SCRAM_ITERATIONS)
    stored_key = hashlib.sha256(hmac.digest(salted, b"Client Key", "sha256")).digest()
    server_key = hmac.digest(salted, b"Server Key", "sha256")
    return f"SCRAM-SHA-256${SCRAM_ITERATIONS}:{_b64(salt)}${_b64(stored_key)}:{_b64(server_key)}"


def login_sql(password: str, until: datetime) -> str:
    return (
        f"ALTER ROLE {APP_ROLE} WITH LOGIN PASSWORD {literal(scram_verifier(password))} "
        f"VALID UNTIL {literal(until.astimezone(UTC).isoformat(timespec='seconds'))}"
    )


# ---- running the CLI ------------------------------------------------------------------------------------------------
def executable() -> str | None:
    return shutil.which("supabase")


def _child_env() -> dict[str, str]:
    """The environment for the CLI, without the old password variables (the CLI would read SUPABASE_DB_PASSWORD)."""
    env = {k: v for k, v in os.environ.items() if k not in OBSOLETE_SUPABASE_ENV}
    env.pop("SUPABASE_YES", None)  # writes are confirmed with --yes, per call, never for the whole environment
    return env


def _message(stdout: str, stderr: str) -> str:
    """The CLI's error: JSON on stdout ({"_tag": "Error", "error": {"message": ...}}) or plain text on stderr."""
    for chunk in (stdout, stderr):
        with contextlib.suppress(ValueError, AttributeError):
            data = json.loads(chunk)
            if isinstance(data, dict) and data.get("_tag") == "Error":
                return str((data.get("error") or {}).get("message") or data)
    lines = [ln for ln in (stderr or stdout).splitlines() if ln.strip() and "new version" not in ln.lower()
             and "recommend updating" not in ln.lower() and not ln.startswith("Target:")]
    return lines[-1].strip() if lines else "no output"


def explain(message: str, ref: str) -> str:
    """A CLI error as something the user can act on."""
    low = message.lower()
    if "access token" in low or "supabase login" in low or "status 401" in low or "unauthorized" in low:
        return (f"The Supabase CLI is not logged in, or its login cannot reach project {ref}: run `supabase login` "
                f"once (or put SUPABASE_ACCESS_TOKEN in .env). ({message[:200]})")
    if "status 403" in low:
        return f"Your Supabase login has no access to project {ref} ({message[:200]})."
    if "status 404" in low:
        return f"Supabase project {ref} was not found for this login. Check SUPABASE_URL in .env."
    if f'role "{APP_ROLE}" does not exist' in message:
        return f"The {APP_ROLE} login does not exist yet: run `uv run couchpilot db setup` once."
    if m := re.search(r"ERROR:\s+(.*?)(?:\\n|\n|$)", message):
        return f"Supabase could not run the SQL: {m[1].strip()[:400]}"
    return f"The Supabase CLI failed: {message[:400]}"


def query(sql: str, *, read_only: bool = False, ref: str | None = None) -> list[dict[str, Any]]:
    """Run SQL on the remote project with the Supabase CLI's login; the rows of the last statement.

    A multi-statement text runs as one transaction. Writes are confirmed with --yes (this call only)."""
    cli = executable()
    if not cli:
        raise SupabaseCliError(f"Remote mode needs the Supabase CLI. {INSTALL_HINT}")
    ref = ref or supabase_ref()
    fd, name = tempfile.mkstemp(prefix="couchpilot-", suffix=".sql")  # 0600; holds a verifier at most, never a password
    try:
        with os.fdopen(fd, "w", encoding="utf-8", newline="\n") as f:
            f.write(sql)
        args = [cli, "db", "query", f"--remote={ref}", "--read-only" if read_only else "--yes",
                "--agent", "no", "--output-format", "json", "-f", name]
        try:
            r = subprocess.run(args, capture_output=True, text=True, encoding="utf-8", errors="replace", cwd=ROOT,
                               env=_child_env(), timeout=TIMEOUT_SECONDS, check=False)
        except subprocess.TimeoutExpired:
            raise SupabaseCliError(f"The Supabase CLI did not answer in {TIMEOUT_SECONDS} s (is project {ref} paused?).") from None
        except OSError as e:
            raise SupabaseCliError(f"Could not run the Supabase CLI ({e.strerror or e}). {INSTALL_HINT}") from None
    finally:
        Path(name).unlink(missing_ok=True)
    try:
        data = json.loads(r.stdout) if r.stdout.strip() else []
    except ValueError:
        data = None
    if r.returncode != 0 or data is None or (isinstance(data, dict) and data.get("_tag") == "Error"):
        raise SupabaseCliError(explain(_message(r.stdout, r.stderr), ref))
    if isinstance(data, dict):  # the agent-mode envelope: {"boundary": ..., "rows": [...], "warning": ...}
        data = data.get("rows") or []
    return [row for row in data if isinstance(row, dict)] if isinstance(data, list) else []


# ---- the app login --------------------------------------------------------------------------------------------------
def app_login_url(ttl: timedelta = LOGIN_TTL) -> str:
    """A pooler URL for jobhunter_app with a new random password that expires after `ttl` (set through the CLI)."""
    app_db_url("unused")  # a missing pooler URL or a project mismatch fails here, before Supabase is touched
    password = secrets.token_urlsafe(32)
    query(login_sql(password, datetime.now(UTC) + ttl))
    return app_db_url(password)


def connect_app(attempts: int = LOGIN_ATTEMPTS):
    """A PgConnection (couchpilot/db.py) as jobhunter_app, with a fresh one-hour password. SupabaseCliError if the
    CLI or the login fails."""
    import psycopg

    from . import db

    attempt = 1
    while True:
        url = app_login_url()
        try:
            return db.connect(url)
        except psycopg.OperationalError as e:
            last = str(e).strip().splitlines()[-1] if str(e).strip() else type(e).__name__
            # Another run minted after us and replaced the password: mint again.
            if "password authentication failed" in str(e) and attempt < attempts:
                attempt += 1
                time.sleep(random.uniform(0.5, 2.5))
                continue
            raise SupabaseCliError(
                f"Cannot connect to Supabase as {APP_ROLE}: {last}. Check that the project is not paused."
            ) from None
