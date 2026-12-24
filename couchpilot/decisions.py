"""Approve / reject / restore rules shared by `couchpilot approve` and the local Couchpilot dashboard.

The remote dashboard enforces the same rules in SQL: public.couchpilot_decide in
supabase/migrations/20261208000000_couchpilot_dashboard.sql. Keep the two in step.
"""

from __future__ import annotations

from typing import Any, Literal

from . import db
from .config import Settings
from .filters import Filters
from .models import State

Decision = Literal["approve", "reject", "restore"]

REAPPROVABLE = {State.SCORED, State.NEEDS_INPUT, State.NEEDS_MANUAL, State.FAILED, State.REJECTED}
# The dashboard may skip open or attention jobs, never an applied or closed one.
REJECTABLE = {
    State.CANDIDATE, State.DESCRIBED, State.SCORED, State.APPROVED,
    State.NEEDS_INPUT, State.NEEDS_MANUAL, State.EASY_APPLY_MANUAL, State.FAILED,
}
RESTORABLE = {State.APPROVED, State.REJECTED}
REASONS = {"approve": "approved in Couchpilot", "reject": "rejected in Couchpilot", "restore": "restored in Couchpilot"}


class DecisionError(ValueError):
    """The decision is not allowed for this job; the message says why."""


def approve_problem(conn, settings: Settings, row, filters: Filters | None = None) -> str | None:
    """Why this job cannot be approved, or None if it can (the `couchpilot approve` rules)."""
    jid = row["id"]
    cap = settings.limits["max_apps_per_company_30d"]
    if State(row["state"]) not in REAPPROVABLE:
        return f"state is {row['state']}; cannot approve"
    if not conn.execute("SELECT 1 FROM scores WHERE job_id = ?", (jid,)).fetchone():
        return "not scored yet"
    if reason := (filters or Filters(settings)).excluded_company(row["company"]):
        return reason
    db.lock_company(conn, row["company_norm"])
    if db.approved_or_applied_count(conn, row["company_norm"], 30) >= cap:
        return f"{row['company']} already has {cap} approved/applied in 30 days"
    if prev := db.already_sent(conn, jid, row["company_norm"], row["title_norm"]):
        return f"CV already sent for this role (#{prev['job_id']}, {prev['created_at'][:10]})"
    return None


def decide(conn, settings: Settings, job_id: int, decision: str) -> dict[str, Any]:
    """Apply one dashboard decision. Never marks anything applied: submitting stays with /cpilot:apply."""
    row = db.get_job(conn, job_id)
    if row is None:
        raise LookupError(f"Unknown job #{job_id}")
    state = State(row["state"])
    if decision == "approve":
        if problem := approve_problem(conn, settings, row):
            raise DecisionError(f"#{job_id}: {problem}")
        target = State.APPROVED
    elif decision == "reject":
        if state not in REJECTABLE:
            raise DecisionError(f"#{job_id} is {state.value}; cannot skip")
        target = State.REJECTED
    elif decision == "restore":
        if state not in RESTORABLE:
            raise DecisionError(f"#{job_id} is {state.value}; only approved or skipped jobs can be restored")
        if not conn.execute("SELECT 1 FROM scores WHERE job_id = ?", (job_id,)).fetchone():
            raise DecisionError(f"#{job_id} has no score to return to")
        if conn.execute("SELECT 1 FROM applications WHERE job_id = ? AND status = 'applied'", (job_id,)).fetchone():
            raise DecisionError(f"#{job_id} was already sent; it cannot go back to the digest")
        target = State.SCORED
    else:
        raise DecisionError(f"Unknown decision {decision!r}")
    reason = REASONS[decision]
    db.set_state(conn, job_id, target, reason)
    updated = db.get_job(conn, job_id)
    return {
        "id": job_id, "state": target.value, "state_reason": reason,
        "updated_at": updated["updated_at"], "previous_state": state.value,
    }
