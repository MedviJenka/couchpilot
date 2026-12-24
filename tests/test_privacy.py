"""Nothing personal in the repository: real emails, Supabase project refs, home-folder paths, and your own strings."""

from __future__ import annotations

import base64
import json
import re
import subprocess

import pytest

from couchpilot.config import ROOT

_ALLOWED_EMAIL_DOMAINS = ("example.com", "example.org", "example.net", ".test", ".example", ".invalid", "users.noreply.github.com")
_EMAIL = re.compile(r"[\w.+-]+@([\w-]+(?:\.[\w-]+)*\.[a-z]{2,})\b", re.I)
_GENERIC = {
    "a Supabase project ref": re.compile(r"postgres\.[a-z]{20}@|https://[a-z]{20}\.supabase\.co"),
    "a home-folder path": re.compile(r"\b[a-z]:[/\\]+users[/\\]+(?!<)[\w.-]+|/(?:home|Users)/(?!<|runner\b)[\w.-]+/", re.I),
}
_SECRETS = {
    "a Supabase secret key": re.compile(r"\bsb_secret_[A-Za-z0-9_-]{16,}"),
    "a Supabase access token": re.compile(r"\bsbp_[0-9a-f]{32,}"),
}
_JWT = re.compile(r"\beyJ[\w-]{8,}\.(eyJ[\w-]{8,})\.[\w-]{8,}")
# A filled-in secret line in a .env-style file; *.example files hold empty placeholders only.
_SECRET_LINE = re.compile(r"^\s*(?:export\s+)?(\w*_PASSWORD|SUPABASE_ACCESS_TOKEN)[ \t]*=[ \t]*['\"]?(?!\S*\.\.\.)([^\s'\"#<]\S*)", re.M)
_SKIP_SUFFIX = {".pdf", ".png", ".jpg", ".jpeg", ".gif", ".ico", ".webp", ".lock", ".woff", ".woff2", ".crt"}
_SKIP_NAME = {"package-lock.json"}  # this file's own samples are skipped by path below


def _personal_patterns() -> list[str]:
    """Your own strings (name, phone, employers...) from the git-ignored config/personal-patterns.txt, one per line."""
    path = ROOT / "config" / "personal-patterns.txt"
    if not path.exists():
        return []
    lines = path.read_text(encoding="utf-8").splitlines()
    return [x.strip().lower() for x in lines if x.strip() and not x.lstrip().startswith("#")]


def _repo_files() -> list[str]:
    """Tracked files plus untracked ones git would add (not ignored): about to be committed is as bad as committed."""
    try:
        out = subprocess.run(["git", "ls-files", "-z", "--cached", "--others", "--exclude-standard"],
                             cwd=ROOT, capture_output=True, check=True).stdout
    except (OSError, subprocess.CalledProcessError):
        pytest.skip("not a git checkout")
    return sorted({n for n in out.decode("utf-8").split("\x00") if n})


def _service_role_jwt(payload: str) -> bool:
    try:
        claims = json.loads(base64.urlsafe_b64decode(payload + "=" * (-len(payload) % 4)))
    except ValueError:
        return False
    return isinstance(claims, dict) and claims.get("role") == "service_role"


def scan_secrets(text: str, name: str = "") -> list[str]:
    hits = [f"{what} ({m.group(0)[:12]}...)" for what, rx in _SECRETS.items() for m in rx.finditer(text)]
    hits += [f"a service_role JWT ({m.group(0)[:12]}...)" for m in _JWT.finditer(text) if _service_role_jwt(m.group(1))]
    if ".example" not in name:
        hits += [f"a filled-in {m.group(1)}" for m in _SECRET_LINE.finditer(text)]
    return hits


def scan(text: str, own: list[str]) -> list[str]:
    hits = [f"email {m.group(0)}" for m in _EMAIL.finditer(text) if not m.group(1).lower().endswith(_ALLOWED_EMAIL_DOMAINS)]
    hits += [f"{what} ({m.group(0)})" for what, rx in _GENERIC.items() for m in rx.finditer(text)]
    lower = text.lower()
    hits += [f"a line of config/personal-patterns.txt ({p[:3]}...)" for p in own if p in lower]
    return hits


def test_scan_finds_personal_data():
    assert scan("mail me: jane.doe@gmail.com", []) == ["email jane.doe@gmail.com"]
    assert scan("you@example.com, react@18.3.1, @playwright/mcp@0.0.86", []) == []
    assert scan("postgresql://postgres.abcdefghijklmnopqrst@aws-0-eu.pooler.supabase.com", [])
    assert scan("postgresql://postgres.<project-ref>@aws-0-<region>.pooler.supabase.com", []) == []
    assert scan('"C:/Users/jane/cv/.browser-profile"', []) and scan("/home/jane/cv", [])
    assert scan("C:/Users/<you>/cv and /home/runner/work", []) == []
    assert scan("Former employer: ACME Widgets", ["acme widgets"])


def _jwt(claims: dict) -> str:
    part = base64.urlsafe_b64encode(json.dumps(claims).encode()).rstrip(b"=").decode()
    return f"eyJhbGciOiJIUzI1NiJ9.{part}.c2lnbmF0dXJlLXNpZ25hdHVyZQ"


def test_scan_finds_secrets():
    assert scan_secrets("key = 'sb_secret_" + "a1B2" * 8 + "'")
    assert scan_secrets("SUPABASE_ACCESS_TOKEN=sbp_" + "0f" * 20)
    assert scan_secrets(_jwt({"role": "service_role", "iss": "supabase"}))
    assert scan_secrets("SUPABASE_DB_PASSWORD=hunter2\n", ".env.local")
    assert scan_secrets("export SUPABASE_ACCESS_TOKEN='abc'")
    # Names, prefixes in code, anon keys, empty or placeholder values, and example files are fine.
    assert scan_secrets('if key.startswith("sb_secret_") or role == "service_role": SUPABASE_DB_PASSWORD') == []
    assert scan_secrets(_jwt({"role": "anon"})) == []
    placeholders = "SUPABASE_DB_PASSWORD=\nSUPABASE_ACCESS_TOKEN=<token>\nSUPABASE_DB_PASSWORD=  # set me\nSUPABASE_ACCESS_TOKEN=sbp_..."
    assert scan_secrets(placeholders) == []
    assert scan_secrets("SUPABASE_DB_PASSWORD=real", "config/.env.example") == []


def test_no_personal_data_or_secrets_in_repo_files():
    own = _personal_patterns()
    hits = []
    for name in _repo_files():
        path = ROOT / name
        if not path.is_file() or path.suffix.lower() in _SKIP_SUFFIX or path.name in _SKIP_NAME or name == "tests/test_privacy.py":
            continue
        text = path.read_text(encoding="utf-8", errors="ignore")
        hits += [f"{name}: {h}" for h in scan(text, own) + scan_secrets(text, name)]
    assert hits == []
