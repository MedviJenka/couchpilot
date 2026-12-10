import json
from urllib.parse import unquote, urlsplit

import httpx
import pytest

from couchpilot import dbsetup

REF = "abcdefghijklmnopqrst"


def test_admin_url_pooler_swaps_role_keeps_ref_host_and_tls():
    app = "postgresql://jobhunter_app.abcref:app-pw@pooler.example.test:5432/postgres?sslmode=require"
    url = dbsetup.admin_url(app, "adm:in/p@ss")
    parts = urlsplit(url)
    assert parts.username == "postgres.abcref"
    assert unquote(parts.password or "") == "adm:in/p@ss"
    assert parts.hostname == "pooler.example.test" and parts.port == 5432
    assert parts.path == "/postgres" and parts.query == "sslmode=require"
    assert "app-pw" not in url


def test_admin_url_direct_host_uses_plain_postgres():
    url = dbsetup.admin_url("postgresql://jobhunter_app:x@db.example.test/postgres", "pw")
    assert urlsplit(url).username == "postgres"


def test_migration_files_are_ordered_and_named(tmp_path):
    for name in ("20260102000000_second.sql", "20260101000000_first.sql", "notes.sql", "README.md"):
        (tmp_path / name).write_text("SELECT 1;", encoding="utf-8")
    assert [(v, n) for v, n, _ in dbsetup.migration_files(tmp_path)] == [
        ("20260101000000", "first"),
        ("20260102000000", "second"),
    ]


def test_repo_migrations_are_found():
    assert dbsetup.migration_files()  # the real supabase/migrations folder


def _fake(applied):
    """A Query that records each SQL text and answers the migration-history SELECT."""
    log: list[str] = []

    def q(sql):
        log.append(sql)
        return [(v,) for v in applied] if sql.rstrip().endswith("FROM supabase_migrations.schema_migrations") else []

    return q, log


def test_apply_migrations_runs_only_unrecorded_ones(tmp_path):
    (tmp_path / "20260101000000_old.sql").write_text("SELECT 'old';", encoding="utf-8")
    (tmp_path / "20260102000000_new.sql").write_text("SELECT 'it''s' -- 50% ?", encoding="utf-8")
    q, log = _fake(["20260101000000"])
    out = list(dbsetup.apply_migrations(q, dbsetup.migration_files(tmp_path)))
    assert out == ["Applied 20260102000000_new.sql"]
    assert not any("SELECT 'old'" in sql for sql in log)
    step = log[-1]  # the migration and its history row in one text, so one transaction
    assert step.startswith("SELECT 'it''s' -- 50% ?\n;\nINSERT INTO supabase_migrations.schema_migrations")
    assert "VALUES ('20260102000000', 'new', ARRAY['SELECT ''it''''s'' -- 50% ?'])" in step


def test_apply_migrations_up_to_date(tmp_path):
    (tmp_path / "20260101000000_old.sql").write_text("SELECT 1;", encoding="utf-8")
    q, _ = _fake(["20260101000000"])
    assert list(dbsetup.apply_migrations(q, dbsetup.migration_files(tmp_path))) == ["Tables: up to date"]


def test_literal_quotes_and_rejects_nul():
    assert dbsetup.literal("o'brien@x.test") == "'o''brien@x.test'"
    with pytest.raises(dbsetup.SetupError):
        dbsetup.literal("a\x00b")


def test_project_ref():
    assert dbsetup.project_ref(f"https://{REF}.supabase.co/") == REF
    with pytest.raises(dbsetup.SetupError):
        dbsetup.project_ref("https://example.test")


def _api(status, body):
    seen = {}

    def handler(request):
        seen["auth"] = request.headers["Authorization"]
        seen["url"] = str(request.url)
        seen["body"] = json.loads(request.content)
        return httpx.Response(status, json=body)

    client = httpx.Client(base_url=dbsetup.MANAGEMENT_API, transport=httpx.MockTransport(handler))
    return dbsetup.api_query("sbp_token", REF, client), seen


def test_api_query_posts_sql_and_returns_rows():
    q, seen = _api(201, [{"version": "1"}, {"version": "2"}])
    assert q("SELECT 1") == [("1",), ("2",)]
    assert seen["auth"] == "Bearer sbp_token"
    assert seen["url"].endswith(f"/v1/projects/{REF}/database/query")
    assert seen["body"] == {"query": "SELECT 1"}


def test_api_query_errors_are_readable():
    q, _ = _api(401, {"message": "Unauthorized"})
    with pytest.raises(dbsetup.SetupError, match="ACCESS_TOKEN"):
        q("SELECT 1")
    q, _ = _api(400, {"message": "syntax error at or near x"})
    with pytest.raises(dbsetup.SetupError, match="syntax error"):
        q("x")


def test_run_sets_app_password_only_when_login_fails():
    q, log = _fake([])
    out = list(dbsetup.run(q, "pw", "me@x.test", lambda: True))
    assert "App login: works" in out and not any("WITH LOGIN PASSWORD" in s for s in log)
    q, log = _fake([])
    list(dbsetup.run(q, "p'w", None, lambda: False))
    assert "ALTER ROLE jobhunter_app WITH LOGIN PASSWORD 'p''w'" in log
