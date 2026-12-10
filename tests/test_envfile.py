"""The dashboard's "Connect Supabase" form: validation, .env editing, and the couchpilot serve endpoint."""

from __future__ import annotations

import base64
import json
import threading

import pytest

from couchpilot import envfile, server
from tests.test_server import call

URL = "https://example-project.supabase.co"
KEY = "sb_publishable_" + "A1b2C3d4" * 4


def _jwt(role: str) -> str:
    def b64(obj) -> str:
        return base64.urlsafe_b64encode(json.dumps(obj).encode()).decode().rstrip("=")

    return f"{b64({'alg': 'HS256'})}.{b64({'role': role, 'iss': 'supabase'})}.c2lnbmF0dXJlc2lnbmF0dXJl"


def test_validation():
    assert envfile.validate_supabase(f" {URL}/ ", f" {KEY} ") == (URL, KEY)
    assert envfile.validate_supabase(URL, _jwt("anon"))[1] == _jwt("anon")
    for bad_url in ("http://example-project.supabase.co", "https://evil.example.com", "https://x.supabase.co.evil.io", ""):
        with pytest.raises(envfile.EnvInputError, match="Project URL"):
            envfile.validate_supabase(bad_url, KEY)
    for secret in ("sb_secret_" + "x" * 30, _jwt("service_role")):
        with pytest.raises(envfile.EnvInputError, match="secret"):
            envfile.validate_supabase(URL, secret)
    for bad_key in ("hello", "sb_publishable_x", "sb_publishable_" + "x" * 30 + "\nDB_MODE=local"):
        with pytest.raises(envfile.EnvInputError, match="Publishable"):
            envfile.validate_supabase(URL, bad_key)


def test_set_keys_keeps_everything_else(tmp_path):
    env = tmp_path / ".env"
    env.write_bytes(b"# mine\r\nUSER_EMAIL=me@example.com\r\nSUPABASE_URL=https://old.supabase.co\r\nDB_MODE=remote\r\nSUPABASE_URL=dup\r\n")
    envfile.set_keys(env, {"SUPABASE_URL": URL, "SUPABASE_PUBLISHABLE_KEY": KEY})
    assert env.read_bytes().decode() == (
        f"# mine\r\nUSER_EMAIL=me@example.com\r\nSUPABASE_URL={URL}\r\nDB_MODE=remote\r\n\r\n"
        f"# Set from the Couchpilot dashboard\r\nSUPABASE_PUBLISHABLE_KEY={KEY}\r\n"
    )
    new = tmp_path / "new.env"
    envfile.set_keys(new, {"SUPABASE_URL": URL})
    assert new.read_text(encoding="utf-8") == f"# Set from the Couchpilot dashboard\nSUPABASE_URL={URL}\n"


def test_serve_saves_supabase_to_env(tmp_path, settings, monkeypatch):
    monkeypatch.delenv("USER_EMAIL", raising=False)
    monkeypatch.delenv("SUPABASE_URL", raising=False)
    monkeypatch.delenv("SUPABASE_PUBLISHABLE_KEY", raising=False)
    env = tmp_path / ".env"
    env.write_text("DB_MODE=remote\nSUPABASE_DB_PASSWORD=keep-me\n", encoding="utf-8")
    dist = tmp_path / "dist"
    dist.mkdir()
    (dist / "index.html").write_text("x", encoding="utf-8")
    runtime = {"mode": "remote", "email": None, "supabaseUrl": None, "supabaseKey": None}
    httpd = server.CouchpilotServer(0, mode="remote", db_path=None, dist=dist, runtime=runtime, settings=settings, env_path=env)
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    try:
        port = httpd.server_address[1]
        body = {"supabaseUrl": URL, "supabaseKey": KEY}
        assert call(port, "POST", "/couchpilot/env", body, {"Origin": "https://evil.example.com"})[0] == 403
        assert call(port, "POST", "/couchpilot/env", {**body, "supabaseKey": "sb_secret_" + "x" * 30})[0] == 400
        assert call(port, "GET", "/couchpilot/env")[0] == 405
        assert "SUPABASE_URL" not in env.read_text(encoding="utf-8")
        status, out, _ = call(port, "POST", "/couchpilot/env", body, {"Origin": f"http://127.0.0.1:{port}"})
        assert status == 200 and out["runtime"]["supabaseUrl"] == URL and out["runtime"]["supabaseKey"] == KEY
        assert call(port, "GET", "/couchpilot.json")[1]["supabaseKey"] == KEY
        text = env.read_text(encoding="utf-8")
        assert "SUPABASE_DB_PASSWORD=keep-me" in text and f"SUPABASE_URL={URL}" in text and f"SUPABASE_PUBLISHABLE_KEY={KEY}" in text
    finally:
        httpd.shutdown()
        httpd.server_close()
