"""Remote mode signs in through the Supabase CLI: no database password is read, stored or sent in the clear."""

from __future__ import annotations

import json
import subprocess
from datetime import UTC, datetime
from pathlib import Path
from urllib.parse import unquote, urlsplit

import pytest

from couchpilot import config, supabase_cli

REF = "t3st5ref0fixture0001"
OTHER = "0ther5ref0fixture002"
POOLER = f"postgresql://postgres.{REF}@aws-0-eu-test.pooler.supabase.com:5432/postgres"


@pytest.fixture
def project(monkeypatch, tmp_path):
    """SUPABASE_URL and a `supabase link` folder with the pooler URL; no profile.yaml pooler."""
    link = tmp_path / "link"
    link.mkdir()
    (link / "pooler-url").write_text(POOLER + "\n", encoding="utf-8")
    monkeypatch.setattr(config, "LINK_DIR", link)
    monkeypatch.setattr(config, "CONFIG_DIR", tmp_path / "config")
    monkeypatch.setenv("SUPABASE_URL", f"https://{REF}.supabase.co")
    return link


class FakeRun:
    """Stands in for subprocess.run: records the call and the SQL file's text while it exists."""

    def __init__(self, stdout="[]", stderr="", returncode=0):
        self.result = subprocess.CompletedProcess([], returncode, stdout, stderr)
        self.calls: list[dict] = []

    def __call__(self, args, **kw):
        sql_file = Path(args[args.index("-f") + 1])
        self.calls.append({"args": args, "sql": sql_file.read_text(encoding="utf-8"), "file": sql_file, **kw})
        return self.result


@pytest.fixture
def cli(monkeypatch, project):
    def install(**result):
        fake = FakeRun(**result)
        monkeypatch.setattr(supabase_cli, "executable", lambda: "supabase")
        monkeypatch.setattr(supabase_cli.subprocess, "run", fake)
        return fake

    return install


# ---- the project ----------------------------------------------------------------------------------------------------
def test_ref_comes_from_supabase_url_or_the_link(monkeypatch, project):
    assert config.supabase_ref() == REF
    monkeypatch.delenv("SUPABASE_URL")
    with pytest.raises(config.DatabaseNotConfigured, match="supabase link"):
        config.supabase_ref()
    (project / "project-ref").write_text(REF, encoding="utf-8")
    assert config.supabase_ref() == REF


def test_ref_mismatch_between_url_and_link_is_an_error(project):
    (project / "project-ref").write_text(OTHER, encoding="utf-8")
    with pytest.raises(config.ConfigError, match=f"supabase link --project-ref {REF}"):
        config.supabase_ref()


def test_app_url_is_jobhunter_app_on_the_pooler(project, tmp_path):
    url = urlsplit(config.app_db_url("p@ss:w/rd"))
    assert unquote(url.username) == f"jobhunter_app.{REF}" and unquote(url.password) == "p@ss:w/rd"
    assert (url.hostname, url.port, url.path) == ("aws-0-eu-test.pooler.supabase.com", 5432, "/postgres")
    assert url.query == "sslmode=require"
    (tmp_path / "config").mkdir()
    (tmp_path / "config" / "supabase-ca.crt").write_text("x", encoding="utf-8")
    assert "sslmode=verify-full" in config.app_db_url("x")


def test_app_url_refuses_a_pooler_of_another_project(project):
    (project / "pooler-url").write_text(POOLER.replace(REF, OTHER), encoding="utf-8")
    with pytest.raises(config.ConfigError, match=f"is for project {OTHER}"):
        config.app_db_url("x")


def test_no_pooler_url_says_to_link(monkeypatch, project):
    (project / "pooler-url").unlink()
    with pytest.raises(config.DatabaseNotConfigured, match="supabase link"):
        config.app_db_url("x")


# ---- running the CLI ------------------------------------------------------------------------------------------------
def test_query_runs_the_cli_with_a_temp_file_and_returns_rows(cli, monkeypatch):
    monkeypatch.setenv("SUPABASE_DB_PASSWORD", "old-password")
    fake = cli(stdout=json.dumps([{"a": 1, "b": "x"}]))
    assert supabase_cli.query("SELECT 1 AS a, 'x' AS b") == [{"a": 1, "b": "x"}]
    call = fake.calls[0]
    args = call["args"]
    assert args[:3] == ["supabase", "db", "query"] and f"--remote={REF}" in args and "--yes" in args
    assert args[args.index("--agent") + 1] == "no" and args[args.index("--output-format") + 1] == "json"
    assert call["sql"] == "SELECT 1 AS a, 'x' AS b"  # the SQL went through a file, not the command line
    assert not call["file"].exists()  # and the file is gone
    assert "SUPABASE_DB_PASSWORD" not in call["env"] and "SUPABASE_YES" not in call["env"]


def test_read_only_queries_do_not_confirm_writes(cli):
    fake = cli(stdout="[]")
    supabase_cli.query("SELECT 1", read_only=True)
    assert "--read-only" in fake.calls[0]["args"] and "--yes" not in fake.calls[0]["args"]


def test_query_accepts_the_agent_envelope(cli):
    cli(stdout=json.dumps({"boundary": "b", "rows": [{"n": 2}], "warning": "untrusted"}))
    assert supabase_cli.query("SELECT 2 AS n") == [{"n": 2}]


@pytest.mark.parametrize(("message", "expected"), [
    ('unexpected status 401: {"message":"Invalid access token"}', "supabase login"),
    ('unexpected status 400: {"message":"Failed to run sql query: ERROR:  42P01: relation \\"x\\" does not exist\\n"}',
     "42P01: relation"),
    ('unexpected status 400: {"message":"ERROR:  42704: role \\"jobhunter_app\\" does not exist"}', "db setup"),
    ("unexpected status 404: not found", "SUPABASE_URL"),
])
def test_cli_errors_are_readable(cli, message, expected):
    cli(stdout=json.dumps({"_tag": "Error", "error": {"message": message}}), returncode=1)
    with pytest.raises(supabase_cli.SupabaseCliError, match=expected):
        supabase_cli.query("SELECT 1")


def test_not_logged_in_on_stderr(cli):
    cli(stdout="", stderr="Access token not provided. Supply an access token by running supabase login", returncode=1)
    with pytest.raises(supabase_cli.SupabaseCliError, match="not logged in"):
        supabase_cli.query("SELECT 1")


def test_missing_cli_says_how_to_install(project):
    with pytest.raises(supabase_cli.SupabaseCliError, match="Install the Supabase CLI"):
        supabase_cli.query("SELECT 1")


# ---- the one-hour app login -----------------------------------------------------------------------------------------
def test_login_sql_sends_a_verifier_never_the_password():
    until = datetime(2027, 1, 2, 3, 4, 5, tzinfo=UTC)
    sql = supabase_cli.login_sql("pässw'rd", until)
    assert sql.startswith("ALTER ROLE jobhunter_app WITH LOGIN PASSWORD 'SCRAM-SHA-256$4096:")
    assert "pässw" not in sql and sql.endswith("VALID UNTIL '2027-01-02T03:04:05+00:00'")


def test_each_login_mints_a_new_password(cli):
    fake = cli(stdout="[]")
    a, b = supabase_cli.app_login_url(), supabase_cli.app_login_url()
    pa, pb = unquote(urlsplit(a).password), unquote(urlsplit(b).password)
    assert pa != pb and len(pa) >= 40
    assert all(p not in c["sql"] for c in fake.calls for p in (pa, pb))  # only verifiers reached the CLI
    assert all("VALID UNTIL" in c["sql"] for c in fake.calls)


def test_connect_retries_when_another_run_replaced_the_password(monkeypatch, project):
    import psycopg

    from couchpilot import db

    urls = iter(["u1", "u2", "u3"])
    monkeypatch.setattr(supabase_cli, "app_login_url", lambda: next(urls))
    monkeypatch.setattr(supabase_cli.time, "sleep", lambda s: None)
    tried = []

    def connect(url):
        tried.append(url)
        if url != "u3":
            raise psycopg.OperationalError('FATAL:  password authentication failed for user "jobhunter_app"')
        return "conn"

    monkeypatch.setattr(db, "connect", connect)
    assert supabase_cli.connect_app() == "conn" and tried == ["u1", "u2", "u3"]


def test_connect_does_not_retry_other_failures(monkeypatch, project):
    import psycopg

    from couchpilot import db

    monkeypatch.setattr(supabase_cli, "app_login_url", lambda: "u")

    def connect(url):
        raise psycopg.OperationalError("connection timeout expired")

    monkeypatch.setattr(db, "connect", connect)
    with pytest.raises(supabase_cli.SupabaseCliError, match="timeout"):
        supabase_cli.connect_app()
