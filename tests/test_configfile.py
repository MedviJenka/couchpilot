"""The dashboard's Config page: config/*.yaml read, validated, merged with comments kept, and written."""

from __future__ import annotations

import shutil
import threading
from pathlib import Path

import pytest
import yaml

from couchpilot import configfile, server
from tests.conftest import FIXTURE_CONFIG
from tests.test_server import call

ROOT = Path(__file__).resolve().parents[1]


@pytest.fixture
def cfg(tmp_path):
    d = tmp_path / "config"
    shutil.copytree(FIXTURE_CONFIG, d)
    shutil.copy(ROOT / "config" / "answers.example.yaml", d / "answers.yaml")
    return d


def state(cfg: Path, name: str) -> dict:
    return configfile.read_one(cfg, name)


def test_read_all_lists_every_file(cfg):
    files = {f["name"]: f for f in configfile.read_all(cfg)}
    assert set(files) == set(configfile.FILES)
    assert files["profile"]["exists"] and isinstance(files["profile"]["data"], dict) and files["profile"]["version"]
    (cfg / "answers.yaml").unlink()
    missing = state(cfg, "answers")
    assert not missing["exists"] and missing["version"] is None


@pytest.mark.parametrize("name", ["profile", "roles", "exclusions", "answers"])
def test_unchanged_form_rewrites_nothing(name):
    text = (ROOT / "config" / f"{name}.example.yaml").read_text(encoding="utf-8")
    assert configfile.merged_text(text, yaml.safe_load(text)) == text


def test_form_save_keeps_comments_and_changes_only_the_value(cfg):
    text = (ROOT / "config" / "answers.example.yaml").read_text(encoding="utf-8")
    data = yaml.safe_load(text)
    data["work"]["notice_period"] = "30 days"
    out = configfile.merged_text(text, data)
    changed = [(a, b) for a, b in zip(text.splitlines(), out.splitlines(), strict=True) if a != b]
    assert len(changed) == 1
    assert "notice_period: 30 days" in changed[0][1] and "# e.g." in changed[0][1]


def test_save_writes_backup_and_rejects_stale_version(cfg):
    before = state(cfg, "profile")
    data = before["data"]
    data.setdefault("auto_apply", {})["min_fit"] = 90
    after = configfile.save(cfg, "profile", before["version"], data=data)
    assert after["data"]["auto_apply"]["min_fit"] == 90
    assert (cfg / "profile.yaml.bak").read_text(encoding="utf-8") == before["text"]
    with pytest.raises(configfile.ConfigConflict):
        configfile.save(cfg, "profile", before["version"], data=data)


@pytest.mark.parametrize(
    ("name", "edit", "needle"),
    [
        ("profile", lambda d: d.setdefault("limits", {}).update(apply_per_run=50), "limits.apply_per_run"),
        ("profile", lambda d: d.setdefault("limits", {}).update(max_apps_per_company_30d=3), "max_apps_per_company_30d"),
        ("profile", lambda d: d.setdefault("limits", {}).update(linkedin_wait_seconds=[2, 5]), "linkedin_wait_seconds"),
        ("profile", lambda d: d.setdefault("candidate", {}).update(contact="me@example.com"), "email"),
        ("profile", lambda d: d.update(cvs={}), "cvs"),
        ("roles", lambda d: d["rules"].append({"family": next(iter(d["families"])), "pattern": "(unclosed"}), "regex"),
        ("roles", lambda d: next(iter(d["families"].values())).update(cv="nope"), "must be one of the CVs"),
        ("exclusions", lambda d: d.update(companies=[{"aliases": ["x"]}]), "needs a name"),
        ("answers", lambda d: d["identity"].update(email="me@example.com"), "USER_EMAIL"),
    ],
)
def test_invalid_saves_are_refused(cfg, name, edit, needle):
    before = state(cfg, name)
    data = before["data"]
    edit(data)
    with pytest.raises(configfile.ConfigInputError) as e:
        configfile.save(cfg, name, before["version"], data=data)
    assert any(needle in p for p in e.value.problems), e.value.problems
    assert state(cfg, name)["text"] == before["text"]  # nothing written


def test_text_save_and_bad_yaml(cfg):
    before = state(cfg, "exclusions")
    with pytest.raises(configfile.ConfigInputError, match="Not valid YAML"):
        configfile.save(cfg, "exclusions", before["version"], text="companies: [\n")
    with pytest.raises(configfile.ConfigInputError, match="Unknown config file"):
        configfile.save(cfg, "../.env", None, text="x: 1")
    new = before["text"] + "\n# a note\n"
    assert configfile.save(cfg, "exclusions", before["version"], text=new)["text"].endswith("# a note\n")


def test_config_over_http(tmp_path, cfg, settings):
    dist = tmp_path / "dist"
    dist.mkdir()
    (dist / "index.html").write_text("<!doctype html>", encoding="utf-8")
    runtime = {"mode": "remote", "email": None, "supabaseUrl": None, "supabaseKey": None}
    httpd = server.CouchpilotServer(0, mode="remote", db_path=None, dist=dist, runtime=runtime, settings=settings, config_dir=cfg)
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    port = httpd.server_address[1]
    try:
        status, body, _ = call(port, "GET", "/couchpilot/config")
        assert status == 200
        profile = next(f for f in body["files"] if f["name"] == "profile")
        data = profile["data"]
        data["scoring"]["digest_min"] = 55
        status, res, _ = call(port, "POST", "/couchpilot/config", {"name": "profile", "version": profile["version"], "data": data})
        assert status == 200 and res["file"]["data"]["scoring"]["digest_min"] == 55
        assert httpd.settings.scoring["digest_min"] == 55  # decisions see the new config at once
        status, res, _ = call(port, "POST", "/couchpilot/config", {"name": "profile", "version": profile["version"], "data": data})
        assert status == 409
        fresh = call(port, "GET", "/couchpilot/config")[1]
        res_version = next(f for f in fresh["files"] if f["name"] == "profile")["version"]
        data["limits"]["apply_per_run"] = 99
        status, res, _ = call(port, "POST", "/couchpilot/config", {"name": "profile", "version": res_version, "data": data})
        assert status == 400 and any("apply_per_run" in p for p in res["problems"])
        evil = {"Origin": "http://evil.example"}
        assert call(port, "POST", "/couchpilot/config", {"name": "profile"}, evil)[0] == 403
        assert call(port, "GET", "/couchpilot/config", headers={"Host": "evil.example"})[0] == 421
    finally:
        httpd.shutdown()
        httpd.server_close()
