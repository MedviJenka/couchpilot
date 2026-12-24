"""CLAUDE.md guardrail 7 (pace and caps) and the CLI refusals that back the other guardrails, enforced in code."""

from __future__ import annotations

import dataclasses
import json

import pytest
from typer.testing import CliRunner

from couchpilot import cli, configfile, db
from couchpilot.config import GUARDRAIL_CAPS, MIN_LINKEDIN_WAIT_SECONDS, ConfigError
from couchpilot.filters import Filters
from couchpilot.models import DescriptionIn, RawJob, State
from couchpilot.pipeline import DiscoverReport, ingest_descriptions, upsert
from couchpilot.scoring import write_scores
from tests.conftest import FIXTURE_CONFIG

runner = CliRunner()


def with_limits(settings, **limits):
    profile = {**settings.profile, "limits": {**settings.profile.get("limits", {}), **limits}}
    return dataclasses.replace(settings, profile=profile)


@pytest.fixture
def run(monkeypatch, tmp_path, settings):
    """Invoke the CLI against a throwaway SQLite file and the fixture config (or a variant of it)."""
    path = tmp_path / "jobs.db"
    current = {"settings": settings}
    monkeypatch.setattr(cli, "_conn", lambda: db.connect(path))
    monkeypatch.setattr(cli, "settings", lambda: current["settings"])

    def invoke(*args, st=None):
        current["settings"] = st or settings
        return runner.invoke(cli.app, list(args))

    invoke.path = path
    return invoke


def add_job(conn, settings, profile, n: int, state: State = State.APPROVED, company: str | None = None) -> int:
    job = RawJob(
        source="techmap", company=company or f"Company{n}", title=f"DevOps Engineer {n}",
        url=f"https://www.linkedin.com/jobs/view/{900 + n}/",
    )
    upsert(conn, Filters(settings), job, settings, DiscoverReport())
    if state is State.CANDIDATE:
        conn.commit()
        return n
    ingest_descriptions(conn, settings, [DescriptionIn(id=n, description="Kubernetes", apply_type="external")])
    score = {
        "job_id": n, "fit": 90, "role_family": "devops_platform", "cv_variant": "devops", "seniority_ok": True,
        "why": "CI/CD match.", "cover_note": "I build CI/CD pipelines with GitHub Actions and Kubernetes.",
    }
    ok, errors = write_scores(conn, [score], settings, profile)
    assert ok == 1, errors
    if state is not State.SCORED:
        db.set_state(conn, n, state)
    conn.commit()
    return n


def test_hand_edited_caps_are_clamped(settings):
    raised = with_limits(
        settings, linkedin_page_views_per_run=500, apply_per_run=99, max_apps_per_company_30d=-3,
        linkedin_wait_seconds=[1, 2],
    ).limits
    assert raised["linkedin_page_views_per_run"] == GUARDRAIL_CAPS["linkedin_page_views_per_run"]
    assert raised["apply_per_run"] == GUARDRAIL_CAPS["apply_per_run"]
    assert raised["max_apps_per_company_30d"] == 0
    assert raised["linkedin_wait_seconds"][0] == MIN_LINKEDIN_WAIT_SECONDS
    missing = dataclasses.replace(settings, profile={**settings.profile, "limits": {}}).limits
    assert {k: missing[k] for k in GUARDRAIL_CAPS} == GUARDRAIL_CAPS
    assert with_limits(settings, apply_per_run=3).limits["apply_per_run"] == 3


def test_queue_approved_respects_the_daily_submission_budget(run, settings, profile):
    conn = db.connect(run.path)
    for n in (1, 2, 3):
        add_job(conn, settings, profile, n)
    conn.close()

    res = run("queue", "--state", "approved", "--json", st=with_limits(settings, apply_per_run=0))
    assert json.loads(res.stdout) == [] and "budget spent" in res.stderr

    res = run("queue", "--state", "approved", "--json", "--limit", "50", st=with_limits(settings, apply_per_run=2))
    assert len(json.loads(res.stdout)) == 2  # --limit cannot raise the cap

    conn = db.connect(run.path)
    conn.execute(
        "INSERT INTO applications(job_id, status, company_norm, cv_variant, created_at) VALUES (?,?,?,?,?)",
        (1, "applied", "company1", "devops", db.now()),
    )
    conn.commit()
    conn.close()
    res = run("queue", "--state", "approved", "--json", st=with_limits(settings, apply_per_run=2))
    assert len(json.loads(res.stdout)) == 1


def test_needs_description_respects_views_today(run, settings, profile):
    conn = db.connect(run.path)
    for n in (1, 2, 3):
        add_job(conn, settings, profile, n, State.CANDIDATE)
    db.log_event(conn, db.LINKEDIN_VIEW_EVENT, 1)
    conn.commit()
    conn.close()
    st = with_limits(settings, linkedin_page_views_per_run=2)
    assert len(json.loads(run("queue", "--state", "needs-description", "--json", st=st).stdout)) == 1
    assert len(json.loads(run("queue", "--state", "needs-description", "--json", "--limit", "9", st=st).stdout)) == 1


def test_linkedin_view_logs_waits_and_stops_at_the_cap(run, settings, monkeypatch):
    slept = []
    monkeypatch.setattr(cli.time, "sleep", slept.append)
    st = with_limits(settings, linkedin_page_views_per_run=2)

    first = run("linkedin-view", "--job", "7", st=st)
    assert first.exit_code == 0 and "ok: 1 of 2" in first.stdout and not slept
    second = run("linkedin-view", st=st)
    assert second.exit_code == 0 and "ok: 2 of 2" in second.stdout
    assert slept and 0 < slept[0] <= MIN_LINKEDIN_WAIT_SECONDS
    third = run("linkedin-view", st=st)
    assert third.exit_code == 1 and "LINKEDIN CAP REACHED" in third.stderr

    conn = db.connect(run.path)
    rows = conn.execute("SELECT job_id FROM events WHERE event = ? ORDER BY id", (db.LINKEDIN_VIEW_EVENT,)).fetchall()
    conn.close()
    assert [r[0] for r in rows] == [7, None]


def test_reject_refuses_an_applied_job(run, settings, profile):
    conn = db.connect(run.path)
    add_job(conn, settings, profile, 1, State.APPLIED)
    add_job(conn, settings, profile, 2, State.SCORED)
    conn.close()
    res = run("reject", "1", "2", "99")
    assert "#1: state is applied; cannot reject" in res.stdout
    assert "#2: rejected" in res.stdout and "#99: unknown id" in res.stdout
    conn = db.connect(run.path)
    assert db.get_job(conn, 1)["state"] == "applied"
    conn.close()


def test_mark_force_needs_a_terminal(run, settings, profile):
    conn = db.connect(run.path)
    add_job(conn, settings, profile, 1, State.SCORED)
    conn.close()
    res = run("mark", "1", "applied", "--force")  # CliRunner's stdin is not a TTY, like an agent's
    assert res.exit_code == 1 and "made yourself" in res.stderr
    conn = db.connect(run.path)
    assert db.get_job(conn, 1)["state"] == "scored"
    conn.close()


@pytest.mark.parametrize("rel", ["../.env", ".env", "cvs/../.env", "cvs/notes.txt"])
def test_cv_path_must_be_a_cv_inside_cvs(settings, rel):
    st = dataclasses.replace(settings, profile={**settings.profile, "cvs": {"general": rel}})
    with pytest.raises(ConfigError, match="general"):
        st.cv_path("general")


def test_configfile_rejects_emails_next_to_urls_and_bad_cv_paths():
    text = (FIXTURE_CONFIG / "profile.yaml").read_text(encoding="utf-8")
    with pytest.raises(configfile.ConfigInputError, match="email"):
        configfile.validate(FIXTURE_CONFIG, "profile", text + "\nnote: reach me jane@example.com https://x.io\n")
    with pytest.raises(configfile.ConfigInputError, match="email"):
        configfile.validate(FIXTURE_CONFIG, "profile", text + "\nnote: 'mailto:jane@example.com'\n")
    configfile.validate(FIXTURE_CONFIG, "profile", text + "\nnote: https://user@jobs.example.com/x\n")
    for bad in ("../.env", "cvs/../../secret.pdf", "cvs/cv.txt", "C:/cv.pdf"):
        with pytest.raises(configfile.ConfigInputError, match="cvs"):
            configfile.validate(FIXTURE_CONFIG, "profile", text.replace("cvs/cv-ai.pdf", bad))
