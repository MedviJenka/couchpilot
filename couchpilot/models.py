from __future__ import annotations

from enum import StrEnum
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator


class State(StrEnum):
    FILTERED_OUT = "filtered_out"
    CANDIDATE = "candidate"            # passed title/company filters, no description yet
    DESCRIBED = "described"            # description available, waiting for scoring
    SCORED = "scored"                  # Claude scored it, waiting for your approval
    APPROVED = "approved"              # you approved it; /cpilot:apply may submit it
    REJECTED = "rejected"
    APPLIED = "applied"
    NEEDS_MANUAL = "needs_manual"      # CAPTCHA, account creation, unusual form
    NEEDS_INPUT = "needs_input"        # a required form question has no answer in answers.yaml
    EASY_APPLY_MANUAL = "easy_apply_manual"
    FAILED = "failed"
    CLOSED = "closed"                  # no longer listed / not accepting applications


# States `couchpilot mark` may set (the results of an apply attempt).
MARKABLE = {
    State.APPLIED,
    State.NEEDS_MANUAL,
    State.NEEDS_INPUT,
    State.EASY_APPLY_MANUAL,
    State.FAILED,
    State.CLOSED,
}

# States in which a job is still open on our side (it can disappear from the feed and become CLOSED).
OPEN_STATES = {State.CANDIDATE, State.DESCRIBED, State.SCORED, State.APPROVED}


class RawJob(BaseModel):
    """A job as produced by a source, before filtering."""

    source: str
    company: str
    title: str
    url: str
    level: str | None = None
    city: str | None = None
    category: str | None = None
    description: str | None = None
    apply_url: str | None = None
    apply_type: str | None = None      # set by the source only when it knows (Facebook: manual)
    workplace: str | None = None
    linkedin_id: str | None = None


class Verdict(BaseModel):
    state: State
    reason: str | None = None
    role_family: str | None = None
    prerank: float = 0.0


class DescriptionIn(BaseModel):
    """What Claude sends back after reading a LinkedIn job page through Playwright MCP."""

    model_config = ConfigDict(extra="ignore")

    id: int
    description: str | None = None
    apply_type: Literal["easy_apply", "external", "unknown", "closed"] = "unknown"
    apply_url: str | None = None
    workplace: str | None = None
    city: str | None = None
    company: str | None = None


class FacebookPostIn(BaseModel):
    """One job from a post Claude read in a Facebook group (/cpilot:facebook). A post that offers several roles
    the user wants gives one item per role, numbered with `role_index`."""

    model_config = ConfigDict(extra="ignore")

    post_url: str = Field(min_length=1, max_length=2000)    # the post's permalink
    group: str | None = Field(default=None, max_length=300)
    poster: str | None = Field(default=None, max_length=200)  # who posted it: an HR person, an agency, a recruiter
    company: str | None = Field(default=None, max_length=200)  # the hiring company, only if the post names it
    title: str = Field(min_length=2, max_length=200)          # in English, as a job board would list it
    role_index: int = Field(default=1, ge=1, le=20)
    city: str | None = Field(default=None, max_length=100)
    workplace: Literal["Remote", "Hybrid", "On-site"] | None = None
    text: str = Field(min_length=20, max_length=12000)        # the post text, as written
    job_url: str | None = Field(default=None, max_length=2000)  # a job page outside Facebook, if the post links one
    email: str | None = Field(default=None, max_length=200)     # where the post asks for CVs, if it does


class Score(BaseModel):
    """Claude's assessment of one job. Checked again against settings in `scoring.validate_score`."""

    model_config = ConfigDict(extra="forbid")

    job_id: int
    fit: int = Field(ge=0, le=100)
    role_family: str
    cv_variant: str
    seniority_ok: bool
    location_note: str = Field(default="", max_length=200)
    must_have_gaps: list[str] = Field(default_factory=list, max_length=8)
    why: str = Field(min_length=1, max_length=400)
    cover_note: str = Field(min_length=1, max_length=1200)

    @field_validator("cover_note")
    @classmethod
    def _cover_note_length(cls, v: str) -> str:
        words = len(v.split())
        if words > 120:
            raise ValueError(f"cover_note has {words} words (max 120)")
        return v.strip()
