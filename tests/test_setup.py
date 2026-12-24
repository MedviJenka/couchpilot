"""`couchpilot init` / `doctor` and the example configs."""

from __future__ import annotations

import json
import shutil
from dataclasses import replace
from pathlib import Path

import httpx
import pytest
import yaml

from couchpilot import config, setup
from couchpilot.config import ROOT, ConfigError, load_settings
from couchpilot.filters import Filters
from couchpilot.sources import ats

ME = setup.Identity(full_name="Dana Tester", phone="+49 30 1234567", city="Berlin", country="Germany",
                    country_code="de", github_user="dana-t", email="dana@example.com")


@pytest.fixture
def fresh(tmp_path: Path) -> Path:
    """A new install: only the committed example configs."""
    (tmp_path / "config").mkdir()
    for name in setup.EXAMPLES:
        shutil.copy(ROOT / "config" / f"{name}.example.yaml", tmp_path / "config")
    return tmp_path


def test_examples_load_and_are_consistent(fresh):
    setup.init(fresh, setup.Identity())
    s = load_settings(fresh / "config", fresh)
    Filters(s)  # every regex compiles
    assert {spec["cv"] for spec in s.families.values()} <= set(s.cv_variants)
    assert {r["family"] for r in s.roles["rules"]} <= set(s.families)
    assert s.profile["auto_apply"]["enabled"] is False  # auto-submit is opt-in
    assert [c for c in setup.check_settings(s) if c.status == "missing" and not c.item.startswith("CV ")] == []


def test_init_for_another_country(fresh):
    done = dict(setup.init(fresh, ME))
    assert done["config/profile.yaml"] == "created" and done[".env"].startswith("created")
    profile = yaml.safe_load((fresh / "config" / "profile.yaml").read_text(encoding="utf-8"))
    assert profile["candidate"] == {**profile["candidate"], "full_name": "Dana Tester", "phone": "+49 30 1234567", "home_city": "Berlin"}
    assert profile["github"]["user"] == "dana-t"
    loc = profile["location"]
    assert (loc["country"], loc["country_codes"], loc["preset"], loc["preferred_places"]) == ("Germany", ["DE"], None, ["Berlin"])
    assert profile["sources"]["techmap"]["enabled"] is False
    assert profile["sources"]["facebook"]["groups"] == []  # the example's groups are Israeli
    assert profile["sources"]["facebook"]["join_new_groups"] is True
    rx, codes = ats.locale_from(loc)
    assert rx.search("Remote, Germany") and not rx.search("Tel Aviv") and codes == ("DE",)
    answers = yaml.safe_load((fresh / "config" / "answers.yaml").read_text(encoding="utf-8"))
    assert answers["identity"]["first_name"] == "Dana" and answers["identity"]["last_name"] == "Tester"
    assert answers["links"]["github"] == "https://github.com/dana-t"
    env = (fresh / ".env").read_text(encoding="utf-8")
    assert "USER_EMAIL=dana@example.com" in env and "DB_MODE=local" in env
    servers = json.loads((fresh / ".mcp.json").read_text(encoding="utf-8"))["mcpServers"]
    assert (fresh / ".browser-profile").as_posix() in servers["playwright"]["args"]
    assert setup.BROWSER_MCP in servers["browsermcp"]["args"]  # pinned, like Playwright MCP
    assert (fresh / "cvs").is_dir() and (fresh / "data").is_dir()


def test_init_for_israel_keeps_techmap(fresh):
    setup.init(fresh, replace(ME, country="Israel", country_code="IL", city="Haifa"))
    profile = yaml.safe_load((fresh / "config" / "profile.yaml").read_text(encoding="utf-8"))
    assert profile["location"]["preset"] == "israel" and profile["sources"]["techmap"]["enabled"] is True
    assert len(profile["sources"]["facebook"]["groups"]) == 3


def test_init_never_overwrites(fresh):
    (fresh / "config" / "profile.yaml").write_text("mine: true\n", encoding="utf-8")
    (fresh / ".env").write_text("SECRET=1\n", encoding="utf-8")
    done = dict(setup.init(fresh, ME))
    assert done["config/profile.yaml"].startswith("kept") and done[".env"].startswith("kept")
    assert (fresh / "config" / "profile.yaml").read_text(encoding="utf-8") == "mine: true\n"
    assert (fresh / ".env").read_text(encoding="utf-8") == "SECRET=1\n"


def test_mcp_config_per_os(tmp_path):
    win = setup.mcp_config(tmp_path, windows=True)["mcpServers"]["playwright"]
    nix = setup.mcp_config(tmp_path, windows=False)["mcpServers"]["playwright"]
    assert win["command"] == "cmd" and win["args"][:2] == ["/c", "npx"]
    assert nix["command"] == "npx" and nix["args"][0] == "-y"
    browser = setup.mcp_config(tmp_path, windows=True)["mcpServers"]["browsermcp"]
    assert browser["command"] == "cmd" and browser["args"] == ["/c", "npx", "-y", setup.BROWSER_MCP]
    assert "@latest" not in setup.BROWSER_MCP


def test_missing_config_is_an_error_not_empty_settings(tmp_path):
    (tmp_path / "profile.yaml").write_text("{}", encoding="utf-8")
    with pytest.raises(ConfigError, match=r"roles\.yaml.*exclusions\.yaml.*couchpilot init"):
        load_settings(tmp_path, tmp_path)


def test_doctor_reports_family_without_cv_and_no_sources(settings):
    broken = replace(
        settings,
        roles={**settings.roles, "families": {**settings.families, "extra": {"priority": 0.5, "cv": "nope"}}},
        profile={**settings.profile, "sources": {"techmap": {"enabled": False}, "boards": []}},
    )
    missing = {c.item: c.detail for c in setup.check_settings(broken) if c.status == "missing"}
    assert "cv 'nope'" in missing["family extra"]
    assert "sources.boards" in missing["job sources"]


def test_doctor_on_a_fresh_install_names_what_is_missing(fresh, monkeypatch):
    setup.init(fresh, ME)
    monkeypatch.setattr(config, "ROOT", fresh)
    monkeypatch.setenv("USER_EMAIL", "dana@example.com")
    monkeypatch.setenv("COUCHPILOT_DB", str(fresh / "data" / "jobs.db"))
    for key in ("DB_MODE", "SUPABASE_DB_URL", "SUPABASE_DB_PASSWORD"):
        monkeypatch.delenv(key, raising=False)
    missing = {c.item for c in setup.doctor(fresh) if c.status == "missing"} - {c.item for c in setup.check_tools()}
    # A new user still has to add a CV, build the profile and pick job boards (techmap is Israel only).
    assert missing == {"CV general", "data/profile.md", "job sources"}


def test_mcp_config_blocks_the_local_dashboard(tmp_path, monkeypatch):
    monkeypatch.setenv("COUCHPILOT_PORT", "9999")
    args = setup.mcp_config(tmp_path, windows=False)["mcpServers"]["playwright"]["args"]
    origins = args[args.index("--blocked-origins") + 1].split(";")
    assert {"http://127.0.0.1:9999", "http://localhost:9999", "http://[::1]:9999", "http://localhost:5173"} <= set(origins)


def test_doctor_warns_on_an_old_mcp_json(tmp_path):
    path = tmp_path / ".mcp.json"
    path.write_text('{"mcpServers": {}}', encoding="utf-8")
    assert setup.check_mcp(path).status == "warn"
    path.write_text(json.dumps(setup.mcp_config(tmp_path)), encoding="utf-8")
    assert setup.check_mcp(path).status == "ok"


@pytest.mark.parametrize(("auth", "status"), [
    ({"disable_signup": False, "mailer_autoconfirm": True}, "missing"),
    ({"disable_signup": False, "mailer_autoconfirm": False}, "ok"),
    ({"disable_signup": True, "mailer_autoconfirm": True}, "ok"),
    (None, "warn"),
])
def test_doctor_checks_supabase_auth(tmp_path, monkeypatch, auth, status):
    seen = {}

    def get(url, headers, timeout):
        seen.update(url=url, apikey=headers["apikey"])
        request = httpx.Request("GET", url)
        if auth is None:
            raise httpx.ConnectError("offline", request=request)
        return httpx.Response(200, json=auth, request=request)

    monkeypatch.setattr(httpx, "get", get)
    monkeypatch.setenv("SUPABASE_URL", "https://abc.supabase.example/")
    monkeypatch.setenv("SUPABASE_PUBLISHABLE_KEY", "sb_publishable_x")
    checks = {c.item: c.status for c in setup.check_remote(tmp_path)}
    assert seen == {"url": "https://abc.supabase.example/auth/v1/settings", "apikey": "sb_publishable_x"}
    assert checks["Supabase Auth"] == status
    assert checks["Supabase TLS"] == "warn"
    (tmp_path / "config").mkdir()
    (tmp_path / "config" / "supabase-ca.crt").write_text("x", encoding="utf-8")
    assert {c.item: c.status for c in setup.check_remote(tmp_path)}["Supabase TLS"] == "ok"


def test_doctor_warns_on_old_password_settings_and_a_missing_cli(tmp_path, monkeypatch):
    monkeypatch.setattr(httpx, "get", lambda *a, **k: (_ for _ in ()).throw(httpx.ConnectError("offline")))
    monkeypatch.setenv("SUPABASE_URL", "https://abc.supabase.example")
    monkeypatch.setenv("SUPABASE_DB_PASSWORD", "old")
    checks = {c.item: (c.status, c.detail) for c in setup.check_remote(tmp_path)}
    assert checks["old Supabase password settings"][0] == "warn"
    assert "SUPABASE_DB_PASSWORD" in checks["old Supabase password settings"][1]
    assert checks["supabase CLI"][0] == "missing" and "supabase login" in checks["supabase CLI"][1]
    monkeypatch.setattr(setup.supabase_cli, "executable", lambda: "/usr/bin/supabase")
    monkeypatch.delenv("SUPABASE_DB_PASSWORD")
    checks = {c.item: c.status for c in setup.check_remote(tmp_path)}
    assert checks["supabase CLI"] == "ok" and "old Supabase password settings" not in checks
