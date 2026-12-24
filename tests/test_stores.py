"""DB_MODE (remote/local), USER_EMAIL, the stale-copy guard, `db pull`, and the dashboard decision rules."""

from __future__ import annotations

import pytest

from couchpilot import config, db, decisions, sync
from couchpilot.filters import Filters
from couchpilot.models import DescriptionIn, RawJob, State
from couchpilot.pipeline import DiscoverReport, ingest_descriptions, upsert
from couchpilot.scoring import write_scores

ENV = ("DB_MODE", "COUCHPILOT_DB", "JOBHUNTER_DB", "SUPABASE_DB_URL", "SUPABASE_DB_PASSWORD", "SUPABASE_URL", "USER_EMAIL")
REF = "t3st5ref0fixture0001"
PROJECT = f"https://{REF}.supabase.co"


@pytest.fixture(autouse=True)
def clean_env(monkeypatch):
    """The developer's real .env is loaded on import; every test here starts from a known environment."""
    for key in ENV:
        monkeypatch.delenv(key, raising=False)


def scored_job(conn, settings, profile, n: int, company: str = "Acme", fit: int = 80) -> int:
    job = RawJob(source="techmap", company=company, title=f"DevOps Engineer {n}", url=f"https://www.linkedin.com/jobs/view/{500 + n}/")
    upsert(conn, Filters(settings), job, settings, DiscoverReport())
    ingest_descriptions(conn, settings, [DescriptionIn(id=n, description="Kubernetes", apply_type="external")])
    score = {
        "job_id": n, "fit": fit, "role_family": "devops_platform", "cv_variant": "devops", "seniority_ok": True,
        "why": "CI/CD match.", "cover_note": "I build CI/CD pipelines with GitHub Actions and Kubernetes.",
    }
    ok, errors = write_scores(conn, [score], settings, profile)
    assert ok == 1, errors
    return n


def mark_sent(conn, job_id: int) -> None:
    row = db.get_job(conn, job_id)
    conn.execute(
        "INSERT INTO applications(job_id, status, company_norm, cv_variant, created_at) VALUES (?,?,?,?,?)",
        (job_id, "applied", row["company_norm"], "devops", db.now()),
    )
    db.set_state(conn, job_id, State.APPLIED)
    conn.commit()


# ---- DB_MODE ------------------------------------------------------------------------------------------------------
@pytest.mark.parametrize(
    ("env", "mode"),
    [
        ({}, "local"),  # a new install: no Supabase project anywhere
        ({"SUPABASE_URL": PROJECT}, "remote"),  # a project and no DB_MODE: remote, as before
        ({"SUPABASE_URL": PROJECT, "DB_MODE": "local"}, "local"),
        ({"SUPABASE_DB_PASSWORD": "x"}, "local"),  # an old password line alone no longer means remote
        ({"DB_MODE": "local"}, "local"),
        ({"DB_MODE": " Remote "}, "remote"),
        ({"DB_MODE": "sqlite"}, "local"),
        ({"COUCHPILOT_DB": "data/tmp/test.db"}, "local"),  # legacy: a set file means local
        ({"JOBHUNTER_DB": "data/tmp/test.db"}, "local"),  # the pre-rename name still works
        ({"DB_MODE": "remote", "COUCHPILOT_DB": "data/tmp/test.db"}, "remote"),  # an explicit choice wins
    ],
)
def test_db_mode(monkeypatch, env, mode):
    for k, v in env.items():
        monkeypatch.setenv(k, v)
    assert config.db_mode() == mode


def test_db_mode_typo_is_an_error_not_a_fallback(monkeypatch):
    monkeypatch.setenv("DB_MODE", "locl")
    with pytest.raises(config.DatabaseNotConfigured, match="DB_MODE"):
        config.database_target()


def test_local_target_is_the_sqlite_path(monkeypatch, tmp_path):
    monkeypatch.setenv("DB_MODE", "local")
    assert config.database_target() == config.ROOT / "data" / "jobs.db"
    monkeypatch.setenv("COUCHPILOT_DB", str(tmp_path / "x.db"))
    assert config.database_target() == tmp_path / "x.db"


def test_remote_without_a_project_never_falls_back_to_sqlite(monkeypatch):
    monkeypatch.setenv("DB_MODE", "remote")
    monkeypatch.setenv("SUPABASE_DB_URL", "postgresql://u:p@h:5432/db")  # an old password URL is not a way in
    with pytest.raises(config.DatabaseNotConfigured, match="DB_MODE=local"):
        config.database_target()


def test_remote_target_is_the_project_ref(monkeypatch):
    monkeypatch.setenv("DB_MODE", "remote")
    monkeypatch.setenv("SUPABASE_URL", PROJECT + "/")
    assert config.database_target() == REF


# ---- USER_EMAIL ---------------------------------------------------------------------------------------------------
def test_user_email(monkeypatch):
    assert config.user_email() is None
    monkeypatch.setenv("USER_EMAIL", "  Jenia@Example.COM ")
    assert config.user_email() == "jenia@example.com"
    monkeypatch.setenv("USER_EMAIL", "not-an-email")
    with pytest.raises(config.ConfigError):
        config.user_email()


def test_answers_take_the_email_from_user_email(monkeypatch, tmp_path):
    path = tmp_path / "answers.yaml"
    path.write_text("identity:\n  full_name: Test\n  email: old@example.com\nconsent:\n  privacy_policy: true\n", encoding="utf-8")
    monkeypatch.setenv("USER_EMAIL", "me@example.com")
    answers, warnings = config.load_answers(path)
    assert answers["identity"] == {"full_name": "Test", "email": "me@example.com"}
    assert answers["consent"] == {"privacy_policy": True}
    assert len(warnings) == 1 and "old@example.com" in warnings[0]

    monkeypatch.delenv("USER_EMAIL")
    answers, warnings = config.load_answers(path)
    assert answers["identity"]["email"] is None  # never the stale value: a required email field becomes needs_input
    assert "USER_EMAIL is not set" in warnings[0]


# ---- stale-copy guard and `db pull` -------------------------------------------------------------------------------
def test_local_mode_refuses_a_file_never_copied_from_supabase(monkeypatch, tmp_path, conn, settings, profile):
    path = tmp_path / "local.db"
    monkeypatch.setenv("DB_MODE", "local")
    assert sync.local_store_problem(path) is None  # no Supabase in .env: a local-only setup is fine

    monkeypatch.setenv("SUPABASE_URL", PROJECT)
    assert "never copied from Supabase" in sync.local_store_problem(path)
    db.connect(path).close()  # an empty or old file does not count either
    assert "db pull" in sync.local_store_problem(path)

    scored_job(conn, settings, profile, 1)
    list(sync.pull(conn, path, replace=True))
    assert sync.local_store_problem(path) is None

    monkeypatch.delenv("DB_MODE")
    monkeypatch.setenv("COUCHPILOT_DB", str(tmp_path / "throwaway.db"))
    assert sync.local_store_problem(tmp_path / "throwaway.db") is None  # explicit test file: not guarded


def test_pull_copies_every_table_and_keeps_the_old_file(tmp_path, conn, settings, profile):
    scored_job(conn, settings, profile, 1)
    scored_job(conn, settings, profile, 2, company="Beta")
    mark_sent(conn, 2)
    dest = tmp_path / "local.db"

    lines = list(sync.pull(conn, dest, replace=False))
    assert "jobs: 2 rows" in lines and "applications: 1 rows" in lines
    copy = db.connect(dest)
    assert [r["job_id"] for r in db.sent_applications(copy)] == [2]  # the sent-CV list came along
    assert db.get_meta(copy, "pulled_from") == "supabase" and db.get_meta(copy, "pulled_at")
    assert copy.execute("SELECT state FROM jobs WHERE id = 1").fetchone()[0] == "scored"
    copy.close()

    with pytest.raises(FileExistsError):
        list(sync.pull(conn, dest, replace=False))
    lines = list(sync.pull(conn, dest, replace=True))
    assert any("kept as" in line for line in lines)
    assert len(list(tmp_path.glob("local.*.bak"))) == 1
    assert not list(tmp_path.glob("*.partial"))


# ---- dashboard decisions (DB_MODE=local; the same rules as public.couchpilot_decide) ------------------------------
def test_dashboard_decisions(conn, settings, profile):
    jid = scored_job(conn, settings, profile, 1)
    result = decisions.decide(conn, settings, jid, "approve")
    assert result["state"] == "approved" and result["previous_state"] == "scored"
    with pytest.raises(decisions.DecisionError, match="cannot approve"):
        decisions.decide(conn, settings, jid, "approve")
    assert decisions.decide(conn, settings, jid, "restore")["state"] == "scored"
    assert decisions.decide(conn, settings, jid, "reject")["state"] == "rejected"
    assert decisions.decide(conn, settings, jid, "restore")["state"] == "scored"
    events = [r["event"] for r in conn.execute("SELECT event FROM events WHERE job_id = ? ORDER BY id", (jid,))]
    assert events[-4:] == ["state:approved", "state:scored", "state:rejected", "state:scored"]

    with pytest.raises(LookupError):
        decisions.decide(conn, settings, 999, "approve")
    with pytest.raises(decisions.DecisionError, match="Unknown decision"):
        decisions.decide(conn, settings, jid, "applied")


def test_dashboard_never_touches_a_sent_job(conn, settings, profile):
    jid = scored_job(conn, settings, profile, 1)
    mark_sent(conn, jid)
    for decision in ("approve", "reject", "restore"):
        with pytest.raises(decisions.DecisionError):
            decisions.decide(conn, settings, jid, decision)
    assert db.get_job(conn, jid)["state"] == "applied"


def test_dashboard_approve_keeps_the_company_cap(conn, settings, profile):
    for n in (1, 2, 3):
        scored_job(conn, settings, profile, n)
    decisions.decide(conn, settings, 1, "approve")
    decisions.decide(conn, settings, 2, "approve")
    with pytest.raises(decisions.DecisionError, match="already has 2"):
        decisions.decide(conn, settings, 3, "approve")
