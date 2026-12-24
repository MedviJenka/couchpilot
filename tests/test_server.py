"""`couchpilot serve`: runtime config, the local API, static files, and the loopback / cross-site write guards."""

from __future__ import annotations

import http.client
import json
import shutil
import threading

import pytest

from couchpilot import db, server
from tests.conftest import FIXTURE_CONFIG
from tests.test_stores import mark_sent, scored_job


@pytest.fixture
def local_server(tmp_path, settings, profile):
    cfg = tmp_path / "config"
    shutil.copytree(FIXTURE_CONFIG, cfg)
    path = tmp_path / "jobs.db"
    conn = db.connect(path)
    scored_job(conn, settings, profile, 1)
    scored_job(conn, settings, profile, 2, company="Beta")
    mark_sent(conn, 2)
    conn.close()
    dist = tmp_path / "dist"
    (dist / "assets").mkdir(parents=True)
    (dist / "index.html").write_text("<!doctype html><title>Couchpilot</title>", encoding="utf-8")
    (dist / "assets" / "app-1234.js").write_text("console.log(1)", encoding="utf-8")
    runtime = {"mode": "local", "email": "me@example.com", "supabaseUrl": None, "supabaseKey": None}
    httpd = server.CouchpilotServer(
        0, mode="local", db_path=path, dist=dist, runtime=runtime, settings=settings, config_dir=cfg
    )
    thread = threading.Thread(target=httpd.serve_forever, daemon=True)
    thread.start()
    yield httpd.server_address[1]
    httpd.shutdown()
    httpd.server_close()


def call(port, method, path, body=None, headers=None):
    conn = http.client.HTTPConnection("127.0.0.1", port, timeout=10)
    hdrs = {"Host": f"127.0.0.1:{port}", **(headers or {})}
    payload = json.dumps(body).encode() if body is not None else None
    if payload is not None:
        hdrs.setdefault("Content-Type", "application/json")
    conn.request(method, path, body=payload, headers=hdrs)
    resp = conn.getresponse()
    raw = resp.read()
    conn.close()
    is_json = resp.getheader("Content-Type", "").startswith("application/json")
    return resp.status, (json.loads(raw) if is_json else raw), resp


def test_runtime_config_and_static_files(local_server):
    status, cfg, _ = call(local_server, "GET", "/couchpilot.json")
    assert status == 200 and cfg["mode"] == "local" and cfg["email"] == "me@example.com"
    status, body, resp = call(local_server, "GET", "/triage?job=1")  # client-side route -> index.html
    assert status == 200 and b"Couchpilot" in body and resp.getheader("Cache-Control") == "no-cache"
    assert "frame-ancestors 'none'" in resp.getheader("Content-Security-Policy")
    status, _, resp = call(local_server, "GET", "/assets/app-1234.js")
    assert status == 200 and resp.getheader("Content-Type").startswith("text/javascript")
    assert "immutable" in resp.getheader("Cache-Control")
    assert call(local_server, "GET", "/assets/missing.js")[0] == 404
    assert call(local_server, "GET", "/../pyproject.toml")[0] in (404, 400)


def test_read_api(local_server):
    status, data, _ = call(local_server, "GET", "/api/dataset")
    assert status == 200
    assert [j["id"] for j in data["jobs"]] == [1, 2] and "description" not in data["jobs"][0]
    assert [a["job_id"] for a in data["applications"]] == [2]
    assert data["events"] == sorted(data["events"], key=lambda e: e["id"])
    _, part, _ = call(local_server, "GET", "/api/jobs?ids=2")
    assert [j["state"] for j in part["jobs"]] == ["applied"] and len(part["scores"]) == 1
    _, desc, _ = call(local_server, "GET", "/api/jobs/1/description")
    assert desc == {"description": "Kubernetes"}
    last = data["events"][-1]["id"]
    _, newer, _ = call(local_server, "GET", f"/api/events?after={last}")
    assert newer == []
    assert call(local_server, "GET", "/api/jobs/99/description")[0] == 404


def test_decisions_through_the_api(local_server):
    status, res, _ = call(local_server, "POST", "/api/jobs/1/decision", {"decision": "approve"})
    assert status == 200 and res["state"] == "approved"
    _, events, _ = call(local_server, "GET", "/api/events?after=0")
    assert events[-1]["event"] == "state:approved" and events[-1]["job_id"] == 1
    status, res, _ = call(local_server, "POST", "/api/jobs/2/decision", {"decision": "restore"})
    assert status == 409 and "#2 is applied" in res["error"]
    assert call(local_server, "POST", "/api/jobs/42/decision", {"decision": "approve"})[0] == 404


def test_hand_edited_exclusions_apply_without_restart(local_server, tmp_path):
    port, cfg = local_server, tmp_path / "config"
    exclusions = cfg / "exclusions.yaml"
    exclusions.write_text(
        exclusions.read_text(encoding="utf-8").replace("companies:\n", "companies:\n  - name: Acme\n    aliases: [Acme]\n", 1),
        encoding="utf-8",
    )
    status, _, _ = call(port, "POST", "/api/jobs/1/decision", {"decision": "approve"})
    assert status == 409


def test_dataset_exposes_the_company_cap(local_server):
    _, data, _ = call(local_server, "GET", "/api/dataset")
    assert data["policy"] == {"max_apps_per_company_30d": 2}


def test_csp_names_only_this_supabase_project(monkeypatch):
    monkeypatch.setenv("SUPABASE_URL", "https://abcd.supabase.co/")
    remote = server.csp("remote")
    assert "https://abcd.supabase.co wss://abcd.supabase.co " in remote and "*" not in remote
    assert "supabase" not in server.csp("local")
    monkeypatch.setenv("SUPABASE_URL", "not a url")
    assert "supabase" not in server.csp("remote")


@pytest.mark.parametrize(
    ("headers", "status"),
    [
        ({"Host": "evil.example:80"}, 421),  # DNS rebinding
        ({"Origin": "https://evil.example"}, 403),
        ({"Sec-Fetch-Site": "cross-site"}, 403),
        ({"Content-Type": "text/plain"}, 415),  # what a cross-site form or no-preflight fetch would send
    ],
)
def test_writes_only_from_this_page(local_server, headers, status):
    assert call(local_server, "POST", "/api/jobs/1/decision", {"decision": "reject"}, headers)[0] == status
    _, data, _ = call(local_server, "GET", "/api/dataset")
    assert data["jobs"][0]["state"] == "scored"


def test_vite_dev_origin_is_allowed(local_server):
    status, _, _ = call(local_server, "POST", "/api/jobs/1/decision", {"decision": "reject"}, {"Origin": "http://localhost:5173"})
    assert status == 200


def test_remote_mode_has_no_api(tmp_path, settings):
    dist = tmp_path / "dist"
    dist.mkdir()
    (dist / "index.html").write_text("x", encoding="utf-8")
    runtime = {"mode": "remote", "email": None, "supabaseUrl": "https://x.supabase.co", "supabaseKey": "sb_publishable_x"}
    httpd = server.CouchpilotServer(0, mode="remote", db_path=None, dist=dist, runtime=runtime, settings=settings)
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    try:
        port = httpd.server_address[1]
        assert call(port, "GET", "/api/dataset")[0] == 404
        assert call(port, "GET", "/couchpilot.json")[1]["supabaseUrl"] == "https://x.supabase.co"
    finally:
        httpd.shutdown()
        httpd.server_close()


def test_secret_keys_never_reach_the_page(monkeypatch):
    from couchpilot.config import ConfigError

    assert server.looks_secret("sb_secret_abc")
    assert not server.looks_secret("sb_publishable_abc")
    monkeypatch.delenv("USER_EMAIL", raising=False)
    monkeypatch.setenv("SUPABASE_PUBLISHABLE_KEY", "sb_secret_abc")
    with pytest.raises(ConfigError):
        server.runtime_config("remote")
    monkeypatch.setenv("SUPABASE_PUBLISHABLE_KEY", "sb_publishable_abc")
    monkeypatch.setenv("SUPABASE_URL", "https://x.supabase.co")
    assert server.runtime_config("local") == {"mode": "local", "email": None, "supabaseUrl": None, "supabaseKey": None}
