import base64
import hashlib
import hmac

import pytest

from couchpilot import config, dbsetup

REF = "abcdefghijklmnopqrst"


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
    assert config.ref_from_url(f"https://{REF}.supabase.co/") == REF
    with pytest.raises(config.ConfigError):
        config.ref_from_url("https://example.test")


def test_cli_query_returns_tuples_in_column_order(monkeypatch):
    seen = []
    monkeypatch.setattr(dbsetup.supabase_cli, "query", lambda sql: seen.append(sql) or [{"b": 2, "a": 1}])
    assert dbsetup.cli_query("SELECT 2 AS b, 1 AS a") == [(2, 1)]
    assert seen == ["SELECT 2 AS b, 1 AS a"]


@pytest.fixture
def fixture_settings(monkeypatch, settings):
    monkeypatch.setattr(dbsetup, "settings", lambda: settings)


def test_run_sets_the_owner_and_checks_the_app_login_without_a_password(fixture_settings):
    q, log = _fake([])
    logins = []
    out = list(dbsetup.run(q, "me@x.test", lambda: logins.append(1)))
    assert logins == [1] and out[-1].startswith("App login: works")
    assert "Dashboard owner: me@x.test" in out
    assert not any("PASSWORD" in sql for sql in log)  # setup never sets one: each run mints its own


def test_run_stops_when_the_app_login_fails(fixture_settings):
    def fail():
        raise dbsetup.SetupError("Cannot connect to Supabase as jobhunter_app")

    q, _ = _fake([])
    with pytest.raises(dbsetup.SetupError, match="jobhunter_app"):
        list(dbsetup.run(q, None, fail))


def test_run_pushes_policy_after_migrations(fixture_settings):
    q, log = _fake([])
    out = list(dbsetup.run(q, None, lambda: None))
    assert "Limits and exclusions: copied from config/*.yaml" in out
    assert any(s.startswith("SELECT couchpilot.set_policy(") for s in log)


def test_scram_verifier_matches_rfc_5802():
    verifier = dbsetup.scram_verifier("s3cret pässword")
    method, _, rest = verifier.partition("$")
    params, _, keys = rest.partition("$")
    iterations, salt_b64 = params.split(":")
    stored_b64, server_b64 = keys.split(":")
    assert method == "SCRAM-SHA-256" and iterations == "4096"
    salt = base64.b64decode(salt_b64)
    assert len(salt) == 16
    salted = hashlib.pbkdf2_hmac("sha256", "s3cret pässword".encode(), salt, 4096)
    client_key = hmac.new(salted, b"Client Key", hashlib.sha256).digest()
    assert base64.b64decode(stored_b64) == hashlib.sha256(client_key).digest()
    assert base64.b64decode(server_b64) == hmac.new(salted, b"Server Key", hashlib.sha256).digest()
    assert dbsetup.scram_verifier("s3cret pässword") != verifier  # a fresh salt every time
