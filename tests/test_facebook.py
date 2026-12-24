"""/cpilot:facebook: posts read in Facebook groups become jobs through the usual filters, and its budgets hold."""

from __future__ import annotations

import dataclasses
import json

import pytest
from typer.testing import CliRunner

from couchpilot import cli, db, pipeline, scoring
from couchpilot.digest import route
from couchpilot.models import FacebookPostIn, State
from couchpilot.urls import canonical_url, unwrap_link

runner = CliRunner()
GROUP = "https://www.facebook.com/groups/123456789"
POST = GROUP + "/posts/987654321/?__cft__[0]=AZX&__tn__=%2CO%2CP-R"
TEXT = "דרושה בודקת אוטומציה לחברת סייבר בתל אביב. Python, Playwright, CI. שלחו קורות חיים."


def post(**kw) -> FacebookPostIn:
    base = {"post_url": POST, "group": "QA jobs", "poster": "Dana Recruiter", "title": "QA Automation Engineer", "text": TEXT}
    return FacebookPostIn.model_validate({**base, **kw})


def with_profile(settings, **profile):
    return dataclasses.replace(settings, profile={**settings.profile, **profile})


@pytest.fixture
def run(monkeypatch, tmp_path, settings):
    path = tmp_path / "jobs.db"
    current = {"settings": settings}
    monkeypatch.setattr(cli, "_conn", lambda: db.connect(path))
    monkeypatch.setattr(cli, "settings", lambda: current["settings"])
    monkeypatch.setattr(cli.time, "sleep", lambda s: None)

    def invoke(*args, st=None):
        current["settings"] = st or settings
        return runner.invoke(cli.app, list(args))

    invoke.path = path
    return invoke


# ---- links ----------------------------------------------------------------------------------------------------------
def test_facebook_links_are_canonical():
    assert canonical_url(POST) == GROUP + "/posts/987654321"
    assert canonical_url("https://m.facebook.com/groups/1/permalink/2/?ref=share&mibextid=x") == (
        "https://www.facebook.com/groups/1/permalink/2"
    )
    assert canonical_url("https://www.facebook.com/permalink.php?story_fbid=5&id=6&__cft__=z") == (
        "https://www.facebook.com/permalink.php?story_fbid=5&id=6"
    )


def test_outbound_links_are_unwrapped_and_untracked():
    wrapped = "https://l.facebook.com/l.php?u=https%3A%2F%2Fwww.comeet.com%2Fjobs%2Facme%2F1%3Ffbclid%3Dabc&h=AT0"
    assert unwrap_link(wrapped) == "https://www.comeet.com/jobs/acme/1?fbclid=abc"
    assert canonical_url(unwrap_link(wrapped)) == "https://www.comeet.com/jobs/acme/1"
    assert unwrap_link("https://example.org/x") == "https://example.org/x"


# ---- a post -> a job ------------------------------------------------------------------------------------------------
def test_post_with_a_job_page_points_at_that_page():
    job, problem = pipeline.facebook_job(post(company="Acme", job_url="https://l.facebook.com/l.php?u=https%3A%2F%2Fjobs.lever.co%2Facme%2F42"))
    assert problem is None
    assert job.url == "https://jobs.lever.co/acme/42" and job.apply_type is None and job.apply_url is None
    assert job.company == "Acme" and job.source == "facebook"
    assert job.description.startswith(f"Facebook post in “QA jobs” by Dana Recruiter: {GROUP}/posts/987654321")


def test_post_without_a_job_page_is_applied_to_by_hand():
    job, _ = pipeline.facebook_job(post(email=" HR@Example.com "))
    assert job.url.startswith(GROUP + "/posts/987654321") and job.apply_type == "manual"
    assert job.apply_url == "mailto:hr@example.com"
    assert job.company == "Dana Recruiter (company not named)"
    assert "does not name the hiring company" in job.description and "Apply by email: hr@example.com" in job.description


def test_several_roles_in_one_post_get_their_own_url():
    one, _ = pipeline.facebook_job(post())
    two, _ = pipeline.facebook_job(post(title="DevOps Engineer", role_index=2))
    assert canonical_url(one.url) != canonical_url(two.url)
    assert canonical_url(two.url) == GROUP + "/posts/987654321?cp_role=2"


@pytest.mark.parametrize(("kw", "why"), [
    ({"post_url": "https://example.org/post/1"}, "not a facebook.com link"),
    ({"email": "not-an-address"}, "not an address"),
    ({"poster": None}, "neither the company nor the poster"),
])
def test_bad_posts_are_skipped(kw, why):
    job, problem = pipeline.facebook_job(post(**kw))
    assert job is None and why in problem


def test_a_facebook_link_is_not_a_job_page():
    job, _ = pipeline.facebook_job(post(job_url="https://www.facebook.com/groups/1/posts/2"))
    assert job.apply_type == "manual"


def test_model_rejects_unknown_workplace_and_short_text():
    with pytest.raises(ValueError):
        post(workplace="Office")
    with pytest.raises(ValueError):
        post(text="short")


# ---- ingest ---------------------------------------------------------------------------------------------------------
def test_ingest_stores_described_jobs_and_dedups(conn, settings):
    lines = pipeline.ingest_posts(conn, settings, [post(email="hr@example.com")])
    assert lines[0].startswith("#1: new, described") and "QA Automation Engineer" in lines[0]
    row = db.get_job(conn, 1)
    assert (row["source"], row["ats"], row["apply_type"], row["role_family"]) == ("facebook", "facebook", "manual", "qa_sdet")
    again = pipeline.ingest_posts(conn, settings, [post(email="hr@example.com")])
    assert again[0].startswith("#1: already known")


def test_ingest_applies_exclusions_and_title_rules(conn, settings):
    lines = pipeline.ingest_posts(conn, settings, [
        post(company="Initech Ltd"),
        post(title="Barista", role_index=2),
    ])
    assert "filtered_out (excluded company: Initech" in lines[0]
    assert "filtered_out (no target role family in title)" in lines[1]


def test_old_facebook_jobs_are_closed(conn, settings):
    pipeline.ingest_posts(conn, settings, [post()])
    conn.execute("UPDATE jobs SET last_seen = ?", (db.days_ago(30),))
    conn.commit()
    lines = pipeline.ingest_posts(conn, with_profile(settings, sources={"facebook": {"post_max_age_days": 14}}), [])
    assert "old Facebook jobs closed 1" in lines[-1]
    assert db.get_job(conn, 1)["state"] == "closed"


def test_facebook_settings_accept_names_and_mappings(settings):
    st = with_profile(settings, sources={"facebook": {"groups": ["QA jobs", {"name": "Dev", "url": GROUP}, "", {}]}})
    fb = pipeline.facebook_settings(st)
    assert fb["groups"] == [{"name": "QA jobs", "url": None}, {"name": "Dev", "url": GROUP}]
    assert fb["join_new_groups"] is True and fb["post_max_age_days"] == 14


# ---- after scoring --------------------------------------------------------------------------------------------------
def _scored(conn, settings, profile, p: FacebookPostIn, fit: int = 95) -> int:
    pipeline.ingest_posts(conn, settings, [p])
    jid = conn.execute("SELECT MAX(id) FROM jobs").fetchone()[0]
    score = {"job_id": jid, "fit": fit, "role_family": "qa_sdet", "cv_variant": "sdet", "seniority_ok": True,
             "why": "Playwright match.", "cover_note": "I build Playwright test suites in Python."}
    ok, errors = scoring.write_scores(conn, [score], settings, profile)
    assert ok == 1, errors
    return jid


def test_facebook_jobs_are_never_auto_approved(conn, settings, profile):
    jid = _scored(conn, settings, profile, post(company="Acme", job_url="https://jobs.lever.co/acme/42"))
    approved, notes = scoring.auto_approve(conn, with_profile(settings, auto_apply={"enabled": True, "min_fit": 85}))
    assert approved == [] and any(f"#{jid}: from a Facebook post" in n for n in notes)
    assert db.get_job(conn, jid)["state"] == State.SCORED.value


def test_route_of_a_manual_job(conn, settings, profile):
    jid = _scored(conn, settings, profile, post(email="hr@example.com"))
    assert route(db.get_job(conn, jid)) == "by hand: email hr@example.com"
    jid = _scored(conn, settings, profile, post(title="DevOps Engineer", role_index=2))
    assert route(db.get_job(conn, jid)) == "by hand: see the Facebook post"


# ---- the CLI and its budgets ----------------------------------------------------------------------------------------
def test_ingest_posts_command(run, tmp_path):
    file = tmp_path / "posts.json"
    file.write_text(json.dumps([post().model_dump(), {"post_url": POST, "title": "x", "text": "too short"}]), encoding="utf-8")
    r = run("ingest-posts", "--file", str(file))
    assert r.exit_code == 1  # one item was rejected
    assert "#1: new, described" in r.output and "REJECTED" in r.output


def test_facebook_view_stops_at_the_cap(run, settings):
    from tests.test_guardrails import with_limits

    st = with_limits(settings, facebook_page_views_per_day=2)
    assert run("facebook-view", "--page", GROUP, st=st).exit_code == 0
    assert "2 of 2 Facebook page views" in run("facebook-view", st=st).output
    r = run("facebook-view", st=st)
    assert r.exit_code == 1 and "FACEBOOK CAP REACHED" in r.output
    assert with_limits(settings, facebook_page_views_per_day=500).limits["facebook_page_views_per_day"] == 30


def test_facebook_join_cap_and_never_twice(run, settings):
    from tests.test_guardrails import with_limits

    st = with_limits(settings, facebook_group_joins_per_day=2)
    r = run("facebook-join", "--group", GROUP + "/about?ref=x", st=st)
    assert r.exit_code == 0 and f"join 1 of 2 today: {GROUP}" in r.output
    r = run("facebook-join", "--group", "https://m.facebook.com/groups/123456789/", st=st)
    assert r.exit_code == 1 and "ALREADY ASKED" in r.output
    assert run("facebook-join", "--group", "https://www.facebook.com/groups/2", st=st).exit_code == 0
    r = run("facebook-join", "--group", "https://www.facebook.com/groups/3", st=st)
    assert r.exit_code == 1 and "FACEBOOK JOIN CAP REACHED" in r.output
    assert with_limits(settings, facebook_group_joins_per_day=50).limits["facebook_group_joins_per_day"] == 3
    r = run("facebook-join", "--group", "https://example.org/groups/1", st=st)
    assert r.exit_code != 0


def test_facebook_groups_lists_config_joins_and_budget(run, settings):
    st = with_profile(settings, sources={"facebook": {"groups": ["QA jobs"]}})
    run("facebook-join", "--group", GROUP, st=st)
    data = json.loads(run("facebook-groups", "--json", st=st).output)
    assert data["groups"] == [{"name": "QA jobs", "url": None}]
    assert [j["url"] for j in data["join_requests_sent"]] == [GROUP]
    assert data["budget"]["joins_today"] == 1 and data["budget"]["page_views_cap"] == 30
