"""Nothing personal in the repository: real emails, Supabase project refs, home-folder paths, and your own strings."""

from __future__ import annotations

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
_SKIP_SUFFIX = {".pdf", ".png", ".jpg", ".jpeg", ".gif", ".ico", ".webp", ".lock", ".woff", ".woff2", ".crt"}
_SKIP_NAME = {"package-lock.json"}  # this file's own samples are skipped by path below


def _personal_patterns() -> list[str]:
    """Your own strings (name, phone, employers...) from the git-ignored config/personal-patterns.txt, one per line."""
    path = ROOT / "config" / "personal-patterns.txt"
    if not path.exists():
        return []
    lines = path.read_text(encoding="utf-8").splitlines()
    return [x.strip().lower() for x in lines if x.strip() and not x.lstrip().startswith("#")]


def _tracked_files() -> list[str]:
    try:
        out = subprocess.run(["git", "ls-files", "-z"], cwd=ROOT, capture_output=True, check=True).stdout
    except (OSError, subprocess.CalledProcessError):
        pytest.skip("not a git checkout")
    return [n for n in out.decode("utf-8").split("\x00") if n]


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


def test_no_personal_data_in_tracked_files():
    own = _personal_patterns()
    hits = []
    for name in _tracked_files():
        path = ROOT / name
        if not path.is_file() or path.suffix.lower() in _SKIP_SUFFIX or path.name in _SKIP_NAME or name == "tests/test_privacy.py":
            continue
        hits += [f"{name}: {h}" for h in scan(path.read_text(encoding="utf-8", errors="ignore"), own)]
    assert hits == []
