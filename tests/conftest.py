from __future__ import annotations

import json
from pathlib import Path

import pytest

from couchpilot import config, db, supabase_cli
from couchpilot.config import ROOT, load_settings

FIXTURE_CONFIG = Path(__file__).parent / "fixtures" / "config"
# Settings that config.load_dotenv() copied from the user's .env at import. No test may reach a real database.
_REMOTE_ENV = (
    "SUPABASE_DB_URL", "SUPABASE_DB_PASSWORD", "SUPABASE_DB_USER", "SUPABASE_ACCESS_TOKEN",
    "SUPABASE_URL", "SUPABASE_PUBLISHABLE_KEY", "SUPABASE_SECRET_KEY",
)


@pytest.fixture(autouse=True)
def _no_real_supabase(monkeypatch, tmp_path):
    for name in _REMOTE_ENV:
        monkeypatch.delenv(name, raising=False)
    # Not the developer's `supabase link` state, and never the real Supabase CLI (tests that need one fake it).
    monkeypatch.setattr(config, "LINK_DIR", tmp_path / "no-supabase-link")
    monkeypatch.setattr(supabase_cli, "executable", lambda: None)


@pytest.fixture(scope="session")
def settings():
    """Fictional config from tests/fixtures/config, so tests never depend on the user's own config/*.yaml."""
    return load_settings(FIXTURE_CONFIG, ROOT)


@pytest.fixture
def conn(tmp_path: Path):
    c = db.connect(tmp_path / "jobs.db")
    yield c
    c.close()


@pytest.fixture
def profile():
    return {"private_repo_names": ["skyforge", "side-harness", "trends", "todo", "voicebox", "RoboKit"]}


def write_json(path: Path, obj) -> Path:
    path.write_text(json.dumps(obj), encoding="utf-8")
    return path
