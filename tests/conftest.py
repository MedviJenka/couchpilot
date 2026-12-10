from __future__ import annotations

import json
from pathlib import Path

import pytest

from couchpilot import db
from couchpilot.config import ROOT, load_settings

FIXTURE_CONFIG = Path(__file__).parent / "fixtures" / "config"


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
