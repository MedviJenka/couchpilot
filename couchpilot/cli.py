"""`uv run couchpilot ...`: the only interface between Claude Code commands and the pipeline state."""

from __future__ import annotations

import contextlib
import json
import logging
import sys
import time
from collections import Counter
from datetime import UTC, datetime
from enum import StrEnum
from pathlib import Path
from typing import Annotated, Any

import typer

from . import db, decisions, pipeline, scoring, supabase_cli, sync
from . import digest as digest_mod
from . import profile as profile_mod
from . import setup as setup_mod
from .config import (
    APP_ROLE,
    CONFIG_DIR,
    MIN_PAGE_WAIT_SECONDS,
    ROOT,
    ConfigError,
    database_target,
    db_mode,
    db_path,
    load_answers,
    pooler_base,
    settings,
    supabase_ref,
    user_email,
)
from .digest import route
from .filters import Filters, normalize_company
from .models import MARKABLE, DescriptionIn, FacebookPostIn, State
from .text import normalize_title, role_excerpt, truncate

app = typer.Typer(no_args_is_help=True, add_completion=False, help=__doc__)
profile_app = typer.Typer(no_args_is_help=True, help="Candidate profile from GitHub + CVs.")
app.add_typer(profile_app, name="profile")
db_app = typer.Typer(
    no_args_is_help=True,
    help="Which store holds the state (DB_MODE=remote|local in .env), copying between them, the dashboard owner.",
)
app.add_typer(db_app, name="db")


def _fail(message: str, code: int = 2):
    typer.echo(message, err=True)
    raise typer.Exit(code)


def _connect_remote():
    """jobhunter_app on Supabase, signed in through the Supabase CLI with a new one-hour password (supabase_cli.py),
    with readable errors. Also pushes the caps and exclusions the dashboard enforces."""
    try:
        conn = supabase_cli.connect_app()
    except ConfigError as e:  # CLI missing or logged out, no project, paused project
        _fail(str(e))
    _push_policy(conn)
    return conn


def _push_policy(conn) -> None:
    """Best effort: the dashboard's couchpilot_decide reads the caps and exclusions from couchpilot.policy."""
    import psycopg

    from . import policy

    try:
        policy.push(conn, settings())
    except ConfigError:
        return
    except psycopg.Error as e:
        conn.rollback()
        first = str(e).strip().splitlines()[0] if str(e).strip() else type(e).__name__
        typer.echo(
            f"warning: could not sync limits/exclusions to Supabase ({first}); run `uv run couchpilot db setup`.",
            err=True,
        )


def _conn():
    """The store chosen by DB_MODE in .env. A local file must have been copied from Supabase first (sync.py)."""
    try:
        target = database_target()
    except ConfigError as e:
        _fail(str(e))
    if isinstance(target, Path):
        if problem := sync.local_store_problem(target):
            _fail(problem)
        return db.connect(target)
    return _connect_remote()


def _read_json(file: str) -> Any:
    text = sys.stdin.read() if file == "-" else Path(file).read_text(encoding="utf-8-sig")
    return json.loads(text)


def _echo_json(obj: Any) -> None:
    typer.echo(json.dumps(obj, ensure_ascii=False, indent=2, default=str))


# ---- setup -----------------------------------------------------------------------------------------
@app.command()
def init(
    yes: Annotated[bool, typer.Option("--yes", "-y", help="Don't ask; leave personal fields as placeholders.")] = False,
) -> None:
    """First-time setup: create config/*.yaml, .env (DB_MODE=local) and .mcp.json. Existing files are never changed."""
    who = setup_mod.Identity()
    if not yes:
        typer.echo("Couchpilot setup. Press Enter to skip a question; you can edit config/*.yaml later.\n")
        country = typer.prompt("Country you are job hunting in", default="Israel")
        code = typer.prompt("Its 2-letter ISO code", default="IL" if country.strip().lower() == "israel" else "")
        who = setup_mod.Identity(
            full_name=typer.prompt("Full name", default="", show_default=False),
            phone=typer.prompt("Phone (international format)", default="", show_default=False),
            city=typer.prompt("Home city", default="", show_default=False),
            country=country.strip(),
            country_code=code.strip().upper(),
            github_user=typer.prompt("GitHub user (for your skill profile)", default="", show_default=False),
            email=typer.prompt("Email for applications (USER_EMAIL)", default="", show_default=False).strip(),
        )
    for path, what in setup_mod.init(ROOT, who):
        typer.echo(f"  {path:<26} {what}")
    typer.echo(
        "\nNext:\n"
        "  1. Put your CV PDF(s) in cvs/ and list them under `cvs:` in config/profile.yaml.\n"
        "  2. Edit config/roles.yaml (roles you want), config/exclusions.yaml (companies to skip),\n"
        "     config/answers.yaml (form answers) and `scoring.preferences` in config/profile.yaml.\n"
        + ("" if who.israel else
           "     Outside Israel: add the companies you want to `sources.boards` in config/profile.yaml.\n")
        + "  3. uv run couchpilot profile build      (reads your GitHub repos and CVs)\n"
        "  4. uv run couchpilot doctor             (checks everything)\n"
        "  5. In Claude Code: /cpilot:scan now"
    )


@app.command()
def doctor() -> None:
    """Check tools, config, CVs, the database and the browser setup. Exits 1 if something is missing."""
    marks = {"ok": "OK     ", "warn": "WARN   ", "missing": "MISSING"}
    checks = setup_mod.doctor(ROOT)
    for c in checks:
        typer.echo(f"{marks[c.status]} {c.item}" + (f": {c.detail}" if c.detail else ""))
    missing = sum(c.status == "missing" for c in checks)
    typer.echo(f"\n{missing} missing." if missing else "\nAll set. In Claude Code, run /cpilot:scan now")
    if missing:
        raise typer.Exit(1)


# ---- profile -------------------------------------------------------------------------------------
@profile_app.command("build")
def profile_build() -> None:
    """Scan all GitHub repos (incl. private, via `gh`) and the CV PDFs -> data/profile.{json,md}."""
    p = profile_mod.build(settings())
    pub = sum(1 for r in p["repos"] if not r["private"])
    typer.echo(f"Repos: {len(p['repos'])} ({pub} public, {len(p['private_repo_names'])} private). CVs: {', '.join(p['cvs'])}")
    typer.echo("Top skills: " + ", ".join(f"{k} ({v['weight']})" for k, v in list(p["skills"].items())[:15]))
    typer.echo(f"Wrote {profile_mod.profile_path(settings())}")


# ---- discover / enrich ---------------------------------------------------------------------------
@app.command()
def discover(
    dry_run: Annotated[bool, typer.Option("--dry-run", help="Compute everything, write nothing.")] = False,
    skip_ats: Annotated[bool, typer.Option("--skip-ats", help="Only the techmap CSVs, no company boards.")] = False,
) -> None:
    """Pull techmap + company boards, filter, dedup, store new jobs."""
    with _conn() as conn:
        r = pipeline.discover(conn, settings(), use_boards=not skip_ats, dry_run=dry_run)
    typer.echo(f"{'[dry-run] ' if dry_run else ''}Seen {r.seen} jobs ({dict(r.sources)}); new {r.new}, already known {r.updated}, closed {r.closed}.")
    typer.echo(f"New by state: {dict(r.states)}")
    typer.echo(f"New targets by family: {dict(r.families)}")
    for company, title, reason in r.excluded:
        typer.echo(f"  EXCLUDED: {company}: {title} ({reason})")


@app.command()
def enrich(limit: int = 300) -> None:
    """Fetch descriptions over HTTP for Comeet/Lever/Greenhouse/other non-LinkedIn candidates."""
    with _conn() as conn:
        res = pipeline.enrich(conn, settings(), limit=limit)
    typer.echo(f"Enriched: {dict(res)}")


@app.command()
def refilter() -> None:
    """Re-apply config/roles.yaml + exclusions.yaml to stored jobs that are not approved yet."""
    with _conn() as conn:
        dropped = pipeline.refilter(conn, settings())
    for jid, company, title, reason in dropped:
        typer.echo(f"#{jid} dropped: {company}: {title} ({reason})")
    typer.echo(f"Dropped {len(dropped)} job(s).")


class QueueState(StrEnum):
    needs_description = "needs-description"
    unscored = "unscored"
    scored = "scored"
    approved = "approved"


@app.command()
def queue(
    state: Annotated[QueueState, typer.Option(help="Which work queue to list.")],
    source: Annotated[str | None, typer.Option(help="Filter by ats, e.g. linkedin.")] = None,
    limit: Annotated[int | None, typer.Option(help="Max items (defaults come from config limits).")] = None,
    as_json: Annotated[bool, typer.Option("--json", help="Machine-readable output.")] = False,
) -> None:
    """Work queues for Claude: LinkedIn pages to read, jobs to score, approved jobs to apply to."""
    st = settings()
    lim = st.limits
    with _conn() as conn:
        if state is QueueState.needs_description:
            cap = lim["linkedin_page_views_per_run"]
            budget = max(0, cap - db.events_since(conn, db.LINKEDIN_VIEW_EVENT, db.start_of_local_day()))
            n = budget if limit is None else max(0, min(limit, budget))
            if budget == 0:
                typer.echo(f"LinkedIn budget spent: {cap} page views today; no more pages until tomorrow.", err=True)
            sql = "SELECT * FROM jobs WHERE state = 'candidate' AND description IS NULL AND apply_url IS NULL"
            params: list[Any] = []
            if source:
                sql += " AND ats = ?"
                params.append(source)
            rows = conn.execute(sql + " ORDER BY prerank DESC, id LIMIT ?", (*params, n)).fetchall()
            items = [
                {"id": r["id"], "company": r["company"], "title": r["title"], "city": r["city"], "url": r["url"], "family": r["role_family"]}
                for r in rows
            ]
        elif state is QueueState.unscored:
            n = limit or int(lim.get("score_batch_per_run", 40))
            rows = conn.execute(
                """SELECT j.* FROM jobs j LEFT JOIN scores s ON s.job_id = j.id
                   WHERE j.state = 'described' AND s.job_id IS NULL ORDER BY j.prerank DESC, j.id LIMIT ?""",
                (n,),
            ).fetchall()
            items = [
                {
                    "id": r["id"], "company": r["company"], "title": r["title"], "city": r["city"], "workplace": r["workplace"],
                    "level": r["level"], "family_hint": r["role_family"],
                    "cv_hint": st.families.get(r["role_family"] or "", {}).get("cv"), "route": route(r),
                    "description": role_excerpt(r["description"], 4000),
                }
                for r in rows
            ]
        elif state is QueueState.scored:
            rows = digest_mod.scored_rows(conn, 0)[: limit or 200]
            items = [{"id": r["id"], "fit": r["fit"], "company": r["company"], "title": r["title"], "cv": r["cv_variant"], "route": route(r)} for r in rows]
        else:  # approved
            cap_runs = lim["apply_per_run"]
            budget = max(0, cap_runs - db.applied_since(conn, db.start_of_local_day()))
            n = budget if limit is None else max(0, min(limit, budget))
            if budget == 0:
                typer.echo(f"Submission budget spent: {cap_runs} applications marked applied today.", err=True)
            cap = lim["max_apps_per_company_30d"]
            rows = conn.execute(
                """SELECT j.*, s.cv_variant, s.cover_note, s.fit FROM jobs j JOIN scores s ON s.job_id = j.id
                   WHERE j.state = 'approved' ORDER BY s.fit DESC, j.id""",
            ).fetchall()
            items, skipped = [], []
            filters = Filters(st)
            for r in rows:
                if len(items) >= n:
                    break
                if reason := filters.excluded_company(r["company"]):
                    skipped.append(f"#{r['id']}: {reason}")
                    continue
                if db.applications_last_days(conn, r["company_norm"], 30) >= cap:
                    skipped.append(f"#{r['id']}: already {cap} applications to {r['company']} in 30 days")
                    continue
                if prev := db.already_sent(conn, r["id"], r["company_norm"], r["title_norm"]):
                    skipped.append(f"#{r['id']}: CV already sent for {r['company']}: {r['title']} (#{prev['job_id']}, {prev['created_at'][:10]})")
                    continue
                try:
                    cv_path = str(st.cv_path(r["cv_variant"]))
                except (ConfigError, KeyError) as e:
                    skipped.append(f"#{r['id']}: {e}")
                    continue
                items.append(
                    {
                        "id": r["id"], "company": r["company"], "title": r["title"], "fit": r["fit"],
                        "open_url": r["apply_url"] or r["url"], "listing_url": r["url"], "route": route(r),
                        "cv_variant": r["cv_variant"], "cv_path": cv_path,
                        "cover_note": r["cover_note"],
                    }
                )
            for s in skipped:
                typer.echo(f"SKIP {s}", err=True)
    if as_json:
        _echo_json(items)
    else:
        for it in items:
            typer.echo(" | ".join(str(v) for k, v in it.items() if k not in {"description", "cover_note"}))
        typer.echo(f"({len(items)} items)")


def _page_view(event: str, cap: int, min_wait: float, site: str, job: int | None = None, detail: str | None = None) -> None:
    """Count one page view against today's cap for `site`, after waiting out the minimum gap since the last one."""
    with _conn() as conn:
        views = db.events_since(conn, event, db.start_of_local_day())
        if views >= cap:
            _fail(f"{site.upper()} CAP REACHED: {views} of {cap} {site} page views today. Stop using {site} until tomorrow.", 1)
        last = db.last_event_ts(conn, event)
        conn.commit()  # end the read before sleeping, so the SQLite file is not held
        if last:
            waited = (datetime.now(UTC) - datetime.fromisoformat(last)).total_seconds()
            if waited < min_wait:
                time.sleep(min_wait - waited)
        with db.transaction(conn):
            db.log_event(conn, event, job, detail)
    typer.echo(f"ok: {views + 1} of {cap} {site} page views today")


@app.command("linkedin-view")
def linkedin_view(
    job: Annotated[int | None, typer.Option("--job", help="The job whose LinkedIn page you are about to open.")] = None,
) -> None:
    """Run BEFORE opening any LinkedIn page: enforces the daily page-view cap and the minimum wait between views."""
    lim = settings().limits
    _page_view(db.LINKEDIN_VIEW_EVENT, lim["linkedin_page_views_per_run"], lim["linkedin_wait_seconds"][0], "LinkedIn", job)


# ---- Facebook groups (/cpilot:facebook) ------------------------------------------------------------------------------
def _group_url(url: str) -> str:
    from .urls import canonical_url, is_facebook, unwrap_link

    url = canonical_url(unwrap_link(url))
    base, _, rest = url.partition("/groups/")
    group_id = rest.split("/", 1)[0].split("?", 1)[0]
    if not is_facebook(url) or not group_id:
        raise typer.BadParameter(f"not a Facebook group link: {url}")
    return f"{base}/groups/{group_id}"


@app.command("facebook-view")
def facebook_view(
    page: Annotated[str | None, typer.Option("--page", help="The Facebook URL you are about to open (for the log).")] = None,
) -> None:
    """Run BEFORE opening any Facebook page (/cpilot:facebook): the daily page-view cap and the minimum wait."""
    cap = settings().limits["facebook_page_views_per_day"]
    _page_view(db.FACEBOOK_VIEW_EVENT, cap, MIN_PAGE_WAIT_SECONDS, "Facebook", detail=page[:500] if page else None)


@app.command("facebook-join")
def facebook_join(
    group: Annotated[str, typer.Option("--group", help="The group's URL (facebook.com/groups/...).")],
) -> None:
    """Run BEFORE clicking Join on a Facebook group: a few joins per local day, and never the same group twice."""
    url = _group_url(group)
    cap = settings().limits["facebook_group_joins_per_day"]
    with _conn() as conn, db.transaction(conn):
        prev = conn.execute("SELECT MIN(ts) FROM events WHERE event = ? AND detail = ?", (db.FACEBOOK_JOIN_EVENT, url)).fetchone()[0]
        if prev:
            _fail(f"ALREADY ASKED: a join for {url} was sent on {prev[:10]}. Do not click Join again.", 1)
        joins = db.events_since(conn, db.FACEBOOK_JOIN_EVENT, db.start_of_local_day())
        if joins >= cap:
            _fail(f"FACEBOOK JOIN CAP REACHED: {joins} of {cap} group joins today. Join no more groups until tomorrow.", 1)
        db.log_event(conn, db.FACEBOOK_JOIN_EVENT, None, url)
    typer.echo(f"ok: join {joins + 1} of {cap} today: {url}")


@app.command("facebook-groups")
def facebook_groups(as_json: Annotated[bool, typer.Option("--json", help="Machine-readable output.")] = False) -> None:
    """The Facebook groups to read (sources.facebook in profile.yaml), groups already joined, and today's budget."""
    st = settings()
    fb = pipeline.facebook_settings(st)
    lim = st.limits
    with _conn() as conn:
        since = db.start_of_local_day()
        joined = [
            {"url": r["detail"], "asked_at": r["ts"]}
            for r in conn.execute("SELECT detail, MIN(ts) AS ts FROM events WHERE event = ? GROUP BY detail ORDER BY 2",
                                  (db.FACEBOOK_JOIN_EVENT,)).fetchall()
        ]
        budget = {
            "page_views_today": db.events_since(conn, db.FACEBOOK_VIEW_EVENT, since),
            "page_views_cap": lim["facebook_page_views_per_day"],
            "joins_today": db.events_since(conn, db.FACEBOOK_JOIN_EVENT, since),
            "joins_cap": lim["facebook_group_joins_per_day"],
        }
    out = {**fb, "join_requests_sent": joined, "budget": budget}
    if as_json:
        _echo_json(out)
        return
    for g in fb["groups"]:
        typer.echo(f"group: {g['name'] or '-'}  {g['url'] or '(url not known yet)'}")
    for j in joined:
        typer.echo(f"join requested {j['asked_at'][:10]}: {j['url']}")
    typer.echo(f"join new groups: {fb['join_new_groups']}; posts up to {fb['post_max_age_days']} days old")
    typer.echo(f"today: {budget['page_views_today']}/{budget['page_views_cap']} page views, "
               f"{budget['joins_today']}/{budget['joins_cap']} joins")


@app.command("ingest-posts")
def ingest_posts_cmd(file: Annotated[str, typer.Option(help="JSON file with a list of posts, or - for stdin.")]) -> None:
    """Store jobs Claude read in Facebook group posts: the same filters, exclusions and dedup as discover."""
    from pydantic import ValidationError

    payload = _read_json(file)
    posts, errors = [], []
    for i, raw in enumerate(payload if isinstance(payload, list) else [payload]):
        try:
            posts.append(FacebookPostIn.model_validate(raw))
        except ValidationError as e:
            where = raw.get("post_url", f"item {i}") if isinstance(raw, dict) else f"item {i}"
            errors.append(f"{str(where)[:120]}: " + "; ".join(f"{'.'.join(map(str, x['loc']))}: {x['msg']}" for x in e.errors()))
    with _conn() as conn:
        for line in pipeline.ingest_posts(conn, settings(), posts):
            typer.echo(line)
    for e in errors:
        typer.echo(f"REJECTED {e}", err=True)
    if errors:
        raise typer.Exit(1)


@app.command("ingest-description")
def ingest_description(file: Annotated[str, typer.Option(help="JSON file (object or list), or - for stdin.")]) -> None:
    """Store job descriptions that Claude read from LinkedIn pages."""
    payload = _read_json(file)
    items = [DescriptionIn.model_validate(x) for x in (payload if isinstance(payload, list) else [payload])]
    with _conn() as conn:
        for line in pipeline.ingest_descriptions(conn, settings(), items):
            typer.echo(line)


@app.command("score-write")
def score_write(file: Annotated[str, typer.Option(help="JSON file with a list of scores, or - for stdin.")]) -> None:
    """Validate and store Claude's scores. Invalid items are reported and skipped (exit code 1)."""
    st = settings()
    payload = _read_json(file)
    with _conn() as conn:
        ok, errors = scoring.write_scores(conn, payload, st, profile_mod.load(st))
    typer.echo(f"Stored {ok} score(s).")
    for e in errors:
        typer.echo(f"REJECTED {e}", err=True)
    if errors:
        raise typer.Exit(1)


@app.command()
def digest() -> None:
    """Write data/digests/<today>.md and print the top matches."""
    with _conn() as conn:
        path, rows = digest_mod.build(conn, settings())
    typer.echo(f"Digest: {path}")
    for r in rows[:10]:
        typer.echo(f"  #{r['id']:<5} {r['fit']:>3}  {r['company']}: {r['title']} [{r['cv_variant']}, {route(r)}]")
    if not rows:
        typer.echo("  (no scored matches above the digest threshold yet)")


# ---- decisions -----------------------------------------------------------------------------------
@app.command()
def approve(
    ids: Annotated[list[int] | None, typer.Argument(help="Job ids from the digest.")] = None,
    min_score: Annotated[int | None, typer.Option(help="Approve every scored job with fit >= this.")] = None,
) -> None:
    """Allow /cpilot:apply to submit these jobs."""
    st = settings()
    filters = Filters(st)
    with _conn() as conn, db.transaction(conn):
        targets = list(ids or [])
        if min_score is not None:
            targets += [r["id"] for r in digest_mod.scored_rows(conn, min_score)]
        if not targets:
            typer.echo("Nothing to approve (pass ids or --min-score).")
            raise typer.Exit(1)
        for jid in dict.fromkeys(targets):
            row = db.get_job(conn, jid)
            if row is None:
                typer.echo(f"#{jid}: unknown id")
                continue
            if problem := decisions.approve_problem(conn, st, row, filters):
                typer.echo(f"#{jid}: {problem}")
                continue
            db.set_state(conn, jid, State.APPROVED)
            typer.echo(f"#{jid}: approved: {row['company']}: {row['title']}")


@app.command("auto-approve")
def auto_approve_cmd() -> None:
    """Approve jobs at or above auto_apply.min_fit (daily cap, no Easy Apply) so /cpilot:apply submits them."""
    with _conn() as conn:
        approved, notes = scoring.auto_approve(conn, settings())
    for r in approved:
        typer.echo(f"#{r['id']}: auto-approved (fit {r['fit']}): {r['company']}: {r['title']}")
    for n in notes:
        typer.echo(f"  {n}")
    typer.echo(f"Auto-approved {len(approved)} job(s).")


@app.command()
def reject(ids: list[int]) -> None:
    """Hide jobs from the digest. Applied and closed jobs keep their state."""
    with _conn() as conn, db.transaction(conn):
        for jid in ids:
            row = db.get_job(conn, jid)
            if row is None:
                typer.echo(f"#{jid}: unknown id")
                continue
            if State(row["state"]) not in decisions.REJECTABLE:
                typer.echo(f"#{jid}: state is {row['state']}; cannot reject")
                continue
            db.set_state(conn, jid, State.REJECTED, "rejected by you")
            typer.echo(f"#{jid}: rejected")


@app.command()
def mark(
    job_id: int,
    status: Annotated[str, typer.Argument(help="applied | needs_manual | needs_input | easy_apply_manual | failed | closed")],
    evidence: Annotated[str | None, typer.Option(help="Screenshot path(s), comma-separated.")] = None,
    note: Annotated[str | None, typer.Option(help="What happened / the unanswered question.")] = None,
    force: Annotated[
        bool, typer.Option(help="Record an application you made yourself for a job that was not approved (asks first).")
    ] = False,
) -> None:
    """Record the result of an application attempt."""
    try:
        new_state = State(status)
    except ValueError:
        raise typer.BadParameter(f"unknown status {status}") from None
    if new_state not in MARKABLE:
        raise typer.BadParameter(f"{status} cannot be set with mark")
    if force and not (new_state is State.APPLIED and sys.stdin.isatty()):
        _fail(
            "--force records an application you made yourself; it only works with `applied`, typed by you in a "
            "terminal (it asks to confirm). Agents never use it.",
            1,
        )
    with _conn() as conn, db.transaction(conn):
        row = db.get_job(conn, job_id)
        if row is None:
            typer.echo(f"#{job_id}: unknown id")
            raise typer.Exit(1)
        if new_state is State.APPLIED and row["state"] != State.APPROVED.value:
            if not force:
                typer.echo(f"#{job_id}: state is {row['state']}, not approved. Refusing to mark applied.")
                raise typer.Exit(1)
            if not typer.confirm(f"#{job_id} ({row['company']}: {row['title']}) is {row['state']}. Did you apply yourself?"):
                raise typer.Exit(1)
        if new_state is State.APPLIED and conn.execute(
            "SELECT 1 FROM applications WHERE job_id = ? AND status = 'applied'", (job_id,)
        ).fetchone():
            typer.echo(f"#{job_id}: already recorded as applied. Refusing to record a second submission.")
            raise typer.Exit(1)
        score = conn.execute("SELECT cv_variant FROM scores WHERE job_id = ?", (job_id,)).fetchone()
        conn.execute(
            "INSERT INTO applications(job_id, status, company_norm, cv_variant, evidence, note, created_at) VALUES (?,?,?,?,?,?,?)",
            (job_id, new_state.value, row["company_norm"], score["cv_variant"] if score else None, evidence, note, db.now()),
        )
        db.set_state(conn, job_id, new_state, note)
    typer.echo(f"#{job_id}: {new_state.value}")


@app.command()
def sent(
    company: Annotated[str | None, typer.Option(help="Only this company (matched after normalization).")] = None,
    title: Annotated[str | None, typer.Option(help="With --company: only this job title.")] = None,
    job_id: Annotated[int | None, typer.Option("--id", help="Check one stored job: was its CV (or a repost's) already sent?")] = None,
    days: Annotated[int | None, typer.Option(help="Only the last N days.")] = None,
    as_json: Annotated[bool, typer.Option("--json", help="Machine-readable output.")] = False,
) -> None:
    """CVs already sent (from the active store). Check this before applying so no company gets the same CV twice."""
    if title and not company:
        raise typer.BadParameter("--title needs --company")
    with _conn() as conn:
        if job_id is not None:
            row = db.get_job(conn, job_id)
            if row is None:
                typer.echo(f"#{job_id}: unknown id")
                raise typer.Exit(1)
            prev = db.already_sent(conn, job_id, row["company_norm"], row["title_norm"])
            company_rows = db.sent_applications(conn, row["company_norm"])
            result = {
                "job_id": job_id, "company": row["company"], "title": row["title"],
                "already_sent": dict(prev) if prev else None,
                "sent_to_company_30d": sum(1 for r in company_rows if r["sent_at"] >= db.days_ago(30)),
                "sent_to_company_total": len(company_rows),
            }
            if as_json:
                _echo_json(result)
            elif prev:
                typer.echo(f"#{job_id}: ALREADY SENT: {prev['company']}: {prev['title']} (#{prev['job_id']}, {prev['created_at'][:16]})")
            else:
                typer.echo(f"#{job_id}: not sent yet. {row['company']}: {result['sent_to_company_30d']} sent in 30 days, {result['sent_to_company_total']} total.")
            return
        rows = db.sent_applications(
            conn, normalize_company(company) if company else None, normalize_title(title) if title else None, days
        )
    if as_json:
        _echo_json([dict(r) for r in rows])
        return
    for r in rows:
        typer.echo(f"{r['sent_at'][:16]}  #{r['job_id']:<5} {r['company']}: {r['title']}  [CV {r['cv_variant'] or '-'}]  {r['url']}")
    typer.echo(f"({len(rows)} sent)")


@app.command("migrate-to-supabase")
def migrate_to_supabase(
    sqlite_file: Annotated[Path | None, typer.Option(help="Source SQLite file (default COUCHPILOT_DB or data/jobs.db).")] = None,
    overwrite: Annotated[
        bool, typer.Option(help="Local rows replace Supabase rows with the same id (when switching back from DB_MODE=local).")
    ] = False,
) -> None:
    """Copy the local SQLite state into Supabase by id (safe to re-run; never deletes). Uses SUPABASE_URL + SUPABASE_SECRET_KEY."""
    from . import migrate

    for line in migrate.copy_sqlite_to_supabase(sqlite_file or db_path(), overwrite=overwrite):
        typer.echo(line)


@app.command()
def answers(as_json: Annotated[bool, typer.Option("--json", help="Machine-readable output.")] = False) -> None:
    """Form answers for /cpilot:apply: config/answers.yaml, with identity.email = USER_EMAIL from .env."""
    import yaml

    try:
        data, warnings = load_answers()
    except (ConfigError, FileNotFoundError) as e:
        _fail(str(e))
    for w in warnings:
        typer.echo(f"WARNING {w}", err=True)
    if as_json:
        _echo_json(data)
    else:
        typer.echo(yaml.safe_dump(data, allow_unicode=True, sort_keys=False).rstrip())


# ---- stores ----------------------------------------------------------------------------------------
@db_app.command("status")
def db_status() -> None:
    """Which store is active, what it holds, and USER_EMAIL."""
    try:
        mode, email = db_mode(), user_email()
    except ConfigError as e:
        _fail(str(e))
    typer.echo(f"Mode:       {mode}  ({'Supabase Postgres' if mode == 'remote' else 'local SQLite file'}; DB_MODE in .env)")
    typer.echo(f"USER_EMAIL: {email or 'not set (add USER_EMAIL=... to .env)'}")
    if mode == "local":
        path = db_path()
        shown = path.relative_to(Path.cwd()) if path.is_relative_to(Path.cwd()) else path
        if not path.exists():
            typer.echo(f"File:       {shown} (does not exist yet)")
            if problem := sync.local_store_problem(path):
                typer.echo(problem)
            return
        conn = db.connect(path)
        pulled = db.get_meta(conn, "pulled_at")
        typer.echo(f"File:       {shown}  ({f'copied from Supabase {pulled}' if pulled else 'never copied from Supabase'})")
        if problem := sync.local_store_problem(path):
            conn.close()
            typer.echo(problem)
            raise typer.Exit(1)
    else:
        conn = _connect_remote()
        host = (pooler_base() or "").rsplit("@", 1)[-1]
        verified = (CONFIG_DIR / "supabase-ca.crt").exists()
        typer.echo(f"Database:   {host}  (project {supabase_ref()}, TLS {'verified' if verified else 'encrypted, not verified'})")
        typer.echo(f"Login:      {APP_ROLE}, a new one-hour password from the Supabase CLI each run (none stored)")
    with conn:
        counts = {t: conn.execute(f"SELECT COUNT(*) FROM {t}").fetchone()[0] for t, _ in db.TABLES}
        last = conn.execute("SELECT MAX(created_at) FROM applications WHERE status = 'applied'").fetchone()[0]
        owner = _dashboard_owner(conn) if mode == "remote" else None
    conn.close()
    typer.echo("Rows:       " + ", ".join(f"{t} {n}" for t, n in counts.items()))
    typer.echo(f"Last CV:    {last[:16] if last else 'none sent yet'}")
    if mode == "remote":
        if owner is False:
            typer.echo("Dashboard:  tables not set up (uv run couchpilot db setup)")
        elif owner is None:
            typer.echo("Dashboard:  no owner yet; run `uv run couchpilot db set-owner`")
        else:
            match = "matches USER_EMAIL" if owner == email else "differs from USER_EMAIL; run `uv run couchpilot db set-owner`"
            typer.echo(f"Dashboard:  owner {owner} ({match})")


def _dashboard_owner(conn) -> str | bool | None:
    """The Couchpilot owner email in Supabase; None if unset, False if the dashboard migration is missing."""
    installed = conn.execute(
        """SELECT EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
                          WHERE n.nspname = 'couchpilot' AND p.proname = 'owner_email')"""
    ).fetchone()[0]
    if not installed:
        return False
    return conn.execute("SELECT couchpilot.owner_email()").fetchone()[0]


@db_app.command("pull")
def db_pull(
    replace: Annotated[bool, typer.Option(help="Replace a local file that already has rows (it is kept as a .bak).")] = False,
) -> None:
    """Copy Supabase into the local SQLite file (COUCHPILOT_DB, default data/jobs.db), so DB_MODE=local starts current."""
    dest = db_path()
    src = _connect_remote()
    try:
        for line in sync.pull(src, dest, replace=replace):
            typer.echo(line)
    except FileExistsError as e:
        _fail(str(e))
    except OSError as e:
        _fail(f"Could not replace {dest} ({e.strerror}). Stop `couchpilot serve` or anything else using it and retry.")
    finally:
        src.close()
    if db_mode() != "local":
        typer.echo("DB_MODE is remote, so the CLI keeps using Supabase. Set DB_MODE=local in .env to use this file.")


@db_app.command("setup")
def db_setup() -> None:
    """One-time Supabase setup: create the tables, make USER_EMAIL the dashboard owner, check the app login.

    Runs the admin SQL through the Supabase CLI's login (`supabase login` once; no password). Safe to run again.
    """
    from . import dbsetup

    try:
        ref, email = supabase_ref(), user_email()
    except ConfigError as e:
        _fail(str(e))
    typer.echo(f"Project {ref}, through the Supabase CLI login (no password).")

    def app_login() -> None:
        supabase_cli.connect_app().close()

    try:
        for line in dbsetup.run(dbsetup.cli_query, email, app_login):
            typer.echo(line)
    except ConfigError as e:  # dbsetup.SetupError (the CLI or a step failed; that step was rolled back) and config
        _fail(f"Setup stopped: {e}")
    typer.echo("Done. Open the dashboard and sign in as USER_EMAIL.")


@db_app.command("set-owner")
def db_set_owner() -> None:
    """Make USER_EMAIL the one account that can open the Couchpilot dashboard (remote mode)."""
    try:
        email = user_email()
    except ConfigError as e:
        _fail(str(e))
    if not email:
        _fail("USER_EMAIL is not set in .env.")
    conn = _connect_remote()
    try:
        if _dashboard_owner(conn) is False:
            _fail("The dashboard tables are not in Supabase yet. Run `uv run couchpilot db setup` (it also sets the owner).")
        with db.transaction(conn):
            previous = conn.execute("SELECT couchpilot.set_owner(?)", (email,)).fetchone()[0]
    finally:
        conn.close()
    if previous and previous != email:
        typer.echo(f"Dashboard owner changed: {previous} -> {email}. {previous} can no longer read the pipeline.")
    else:
        typer.echo(f"Dashboard owner: {email}. Sign in with it (magic link or code).")


@app.command()
def serve(
    port: Annotated[int | None, typer.Option(help="Port on 127.0.0.1 (default COUCHPILOT_PORT or 8888).")] = None,
) -> None:
    """Run the Couchpilot dashboard at http://127.0.0.1:<port>; with DB_MODE=local it also serves the local data."""
    import os

    from . import server

    try:
        mode, runtime = db_mode(), server.runtime_config(db_mode())
    except ConfigError as e:
        _fail(str(e))
    if not (server.DIST / "index.html").exists():
        _fail("The dashboard is not built yet. Run once:  cd client && npm ci && npm run build")
    path = None
    if mode == "local":
        path = db_path()
        if problem := sync.local_store_problem(path):
            _fail(problem)
    elif not (runtime["supabaseUrl"] and runtime["supabaseKey"]):
        typer.echo("SUPABASE_URL / SUPABASE_PUBLISHABLE_KEY are not in .env: the page will show demo data.", err=True)
    port = port or int(os.environ.get("COUCHPILOT_PORT") or server.DEFAULT_PORT)
    try:
        httpd = server.CouchpilotServer(port, mode=mode, db_path=path, dist=server.DIST, runtime=runtime, settings=settings())
    except OSError as e:
        _fail(f"Cannot listen on 127.0.0.1:{port} ({e.strerror}). Is Docker or another serve using it? Try --port.")
    where = f"local file {path}" if path else "Supabase (the browser signs in)"
    typer.echo(f"Couchpilot on http://localhost:{port}  ·  data: {where}  ·  owner: {runtime['email'] or 'USER_EMAIL not set'}")
    typer.echo("Ctrl+C to stop.")
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        httpd.server_close()


# ---- inspection ----------------------------------------------------------------------------------
@app.command()
def show(job_id: int) -> None:
    """Everything known about one job."""
    with _conn() as conn:
        row = db.get_job(conn, job_id)
        if row is None:
            typer.echo("unknown id")
            raise typer.Exit(1)
        score = conn.execute("SELECT * FROM scores WHERE job_id = ?", (job_id,)).fetchone()
        apps = conn.execute("SELECT status, evidence, note, created_at FROM applications WHERE job_id = ? ORDER BY id", (job_id,)).fetchall()
    data = dict(row)
    data["description"] = truncate(data.get("description"), 1500)
    data["route"] = route(row)
    if score:
        data["score"] = {**dict(score), "must_have_gaps": json.loads(score["must_have_gaps"] or "[]")}
    data["applications"] = [dict(a) for a in apps]
    _echo_json(data)


@app.command()
def report(
    excluded: Annotated[bool, typer.Option("--excluded", help="List jobs dropped because of excluded companies.")] = False,
    state: Annotated[str | None, typer.Option(help="List jobs in this state.")] = None,
    limit: int = 50,
) -> None:
    """Funnel counts, recent applications, exclusions."""
    with _conn() as conn:
        if excluded:
            rows = conn.execute(
                "SELECT id, company, title, state_reason FROM jobs WHERE state_reason LIKE 'excluded company%' ORDER BY id DESC LIMIT ?",
                (limit,),
            ).fetchall()
            for r in rows:
                typer.echo(f"#{r['id']} {r['company']}: {r['title']} ({r['state_reason']})")
            typer.echo(f"({len(rows)} excluded)")
            return
        if state:
            rows = conn.execute(
                "SELECT id, company, title, state_reason FROM jobs WHERE state = ? ORDER BY updated_at DESC LIMIT ?", (state, limit)
            ).fetchall()
            for r in rows:
                typer.echo(f"#{r['id']} {r['company']}: {r['title']} ({r['state_reason'] or ''})")
            return
        states = Counter(dict(conn.execute("SELECT state, COUNT(*) FROM jobs GROUP BY state").fetchall()))
        fams = conn.execute(
            "SELECT role_family, COUNT(*) FROM jobs WHERE state NOT IN ('filtered_out','closed') GROUP BY role_family ORDER BY 2 DESC"
        ).fetchall()
        apps7 = conn.execute("SELECT COUNT(*) FROM applications WHERE status='applied' AND created_at >= ?", (db.days_ago(7),)).fetchone()[0]
        apps30 = conn.execute("SELECT COUNT(*) FROM applications WHERE status='applied' AND created_at >= ?", (db.days_ago(30),)).fetchone()[0]
    typer.echo("Jobs by state: " + ", ".join(f"{k} {v}" for k, v in states.most_common()))
    typer.echo("Active by family: " + ", ".join(f"{f or '-'} {n}" for f, n in fams))
    typer.echo(f"Applied: {apps7} in the last 7 days, {apps30} in the last 30 days")


def main() -> None:
    for stream in (sys.stdout, sys.stderr):
        with contextlib.suppress(AttributeError, ValueError):
            stream.reconfigure(encoding="utf-8", errors="replace")  # non-Latin titles on Windows consoles
    logging.basicConfig(level=logging.WARNING, format="%(levelname)s %(name)s: %(message)s")
    try:
        app()
    except ConfigError as e:  # missing config/*.yaml, bad DB_MODE, ...: a message, not a traceback
        typer.echo(str(e), err=True)
        raise SystemExit(2) from None


if __name__ == "__main__":
    main()
