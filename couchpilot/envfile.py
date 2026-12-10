"""Updating a few keys in .env, for the dashboard's "Connect Supabase" form.

Only SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY can be written this way, and only after validation: a secret or
service_role key is refused, so it can never end up served to the browser. Every other line of .env is kept as is.
client/devtools/envfile.mjs applies the same rules for the Vite dev server.
"""

from __future__ import annotations

import base64
import json
import os
import re
from pathlib import Path

SUPABASE_URL_RE = re.compile(r"https://[a-z0-9][a-z0-9-]{2,62}\.supabase\.co")
_KEY_RE = re.compile(r"[A-Za-z0-9_.-]{20,2000}")


class EnvInputError(ValueError):
    """A value the form sent that must not go into .env."""


def _jwt_role(key: str) -> str | None:
    parts = key.split(".")
    if len(parts) != 3:
        return None
    try:
        payload = json.loads(base64.urlsafe_b64decode(parts[1] + "=" * (-len(parts[1]) % 4)))
    except (ValueError, UnicodeDecodeError):
        return None
    return payload.get("role") if isinstance(payload, dict) else None


def validate_supabase(url: str, key: str) -> tuple[str, str]:
    """(url, key) cleaned, or EnvInputError. The key must be the publishable (or legacy anon) key."""
    url = (url or "").strip().rstrip("/")
    key = (key or "").strip()
    if not SUPABASE_URL_RE.fullmatch(url):
        raise EnvInputError("Project URL must look like https://<project-ref>.supabase.co (Settings → API in Supabase).")
    if key.startswith("sb_secret_") or _jwt_role(key) == "service_role":
        raise EnvInputError("That is a secret key. Paste the publishable key: it is the only one safe in a browser.")
    if not _KEY_RE.fullmatch(key) or not (key.startswith("sb_publishable_") or _jwt_role(key) == "anon"):
        raise EnvInputError("Publishable key must start with sb_publishable_ (or be the legacy anon key).")
    return url, key


def set_keys(path: Path, values: dict[str, str]) -> None:
    """Set KEY=value lines in a .env file: replace the first definition of each key, drop later duplicates, append
    keys that are missing. Comments, other keys, order and line endings are kept. The file is replaced atomically."""
    for k, v in values.items():
        if not re.fullmatch(r"[A-Z][A-Z0-9_]*", k) or any(c in v for c in "\r\n"):
            raise EnvInputError(f"Refusing to write {k!r}")
    text = path.read_bytes().decode("utf-8-sig") if path.exists() else ""  # bytes, so CRLF line endings stay visible
    newline = "\r\n" if "\r\n" in text else "\n"
    out: list[str] = []
    done: set[str] = set()
    for line in text.splitlines():
        m = re.match(r"\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=", line)
        key = m.group(1) if m else None
        if key in values:
            if key not in done:
                out.append(f"{key}={values[key]}")
                done.add(key)
            continue
        out.append(line)
    missing = [k for k in values if k not in done]
    if missing:
        if out and out[-1].strip():
            out.append("")
        out.append("# Set from the Couchpilot dashboard")
        out += [f"{k}={values[k]}" for k in missing]
    tmp = path.with_name(path.name + ".tmp")
    tmp.write_text(newline.join(out) + newline, encoding="utf-8", newline="")
    os.replace(tmp, path)


def save_supabase(path: Path, url: str, key: str) -> tuple[str, str]:
    """Validate and write SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY to .env; returns the cleaned values."""
    url, key = validate_supabase(url, key)
    set_keys(path, {"SUPABASE_URL": url, "SUPABASE_PUBLISHABLE_KEY": key})
    return url, key
