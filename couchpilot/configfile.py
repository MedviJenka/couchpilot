"""Reading and writing config/*.yaml for the dashboard's Config page.

The page edits either a form (the parsed values) or the raw YAML text. A form save is merged into the existing file
with ruamel.yaml's round-trip mode, so comments, key order and quoting survive; only changed values are rewritten.

Every save is validated first and refused as a whole when anything is wrong:
- the text must parse to a mapping;
- no email address anywhere (USER_EMAIL in .env is the only email the system uses);
- regexes must compile, numbers must be in range, role families must point at a CV in profile.yaml;
- the run caps cannot be raised past the guardrails in CLAUDE.md (40 LinkedIn views, 15 submissions, 2 per company
  per 30 days, waits of at least 8 s).

A save also refuses a file that changed on disk since the page loaded it (version = hash of the bytes), keeps the
previous copy as <name>.yaml.bak, and replaces the file atomically.
"""

from __future__ import annotations

import datetime as dt
import difflib
import hashlib
import io
import os
import re
from pathlib import Path
from typing import Any

import yaml
from ruamel.yaml import YAML
from ruamel.yaml.comments import CommentedMap, CommentedSeq

from .config import CV_SUFFIXES, GUARDRAIL_CAPS, MIN_LINKEDIN_WAIT_SECONDS

FILES = ("profile", "roles", "exclusions", "answers")
MAX_BYTES = 256 * 1024

EMAIL_RE = re.compile(r"[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}")
# Job-board URLs may hold "@" (e.g. user@host auth parts); strip them before looking for an email, but only them.
URL_RE = re.compile(r"https?://\S+", re.IGNORECASE)


class ConfigInputError(ValueError):
    """A config save that must not be written. `problems` lists every reason."""

    def __init__(self, problems: list[str]):
        super().__init__("; ".join(problems))
        self.problems = problems


class ConfigConflict(RuntimeError):
    """The file changed on disk after the page read it."""


def _path(config_dir: Path, name: str) -> Path:
    if name not in FILES:
        raise ConfigInputError([f"Unknown config file {name!r}"])
    return config_dir / f"{name}.yaml"


def _version(raw: bytes | None) -> str | None:
    return hashlib.sha256(raw).hexdigest()[:16] if raw is not None else None


def _jsonable(obj: Any) -> Any:
    if isinstance(obj, dict):
        return {str(k): _jsonable(v) for k, v in obj.items()}
    if isinstance(obj, list):
        return [_jsonable(v) for v in obj]
    if isinstance(obj, dt.date | dt.datetime):
        return obj.isoformat()
    return obj


def read_one(config_dir: Path, name: str) -> dict[str, Any]:
    path = _path(config_dir, name)
    raw = path.read_bytes() if path.exists() else None
    text = raw.decode("utf-8-sig") if raw is not None else ""
    data, error = None, None
    if raw is not None:
        try:
            data = _jsonable(yaml.safe_load(text) or {})
        except yaml.YAMLError as e:
            error = f"Not valid YAML: {e}"
    example = config_dir / f"{name}.example.yaml"
    return {
        "name": name,
        "file": f"config/{name}.yaml",
        "exists": raw is not None,
        "version": _version(raw),
        "text": text,
        "data": data,
        "error": error,
        "example": example.read_text(encoding="utf-8") if raw is None and example.exists() else None,
    }


def read_all(config_dir: Path) -> list[dict[str, Any]]:
    return [read_one(config_dir, name) for name in FILES]


# ---- validation ---------------------------------------------------------------------------------------------------
def _strings(obj: Any, where: str = ""):
    if isinstance(obj, dict):
        for k, v in obj.items():
            yield f"{where}.{k}".lstrip("."), str(k)
            yield from _strings(v, f"{where}.{k}")
    elif isinstance(obj, list):
        for i, v in enumerate(obj):
            yield from _strings(v, f"{where}[{i}]")
    elif isinstance(obj, str):
        yield where.lstrip("."), obj


def _num(problems: list[str], value: Any, where: str, lo: float, hi: float | None = None) -> None:
    if value is None:
        return
    if isinstance(value, bool) or not isinstance(value, int | float):
        problems.append(f"{where} must be a number")
    elif value < lo or (hi is not None and value > hi):
        problems.append(f"{where} must be {f'between {lo} and {hi}' if hi is not None else f'at least {lo}'}")


def _regex(problems: list[str], pattern: Any, where: str) -> None:
    if not isinstance(pattern, str):
        problems.append(f"{where} must be a text pattern")
        return
    try:
        re.compile(pattern)
    except re.error as e:
        problems.append(f"{where} is not a valid regex: {e}")


def _map(value: Any) -> dict:
    return value if isinstance(value, dict) else {}


def _cv_ok(rel: Any) -> bool:
    if not isinstance(rel, str):
        return False
    parts = rel.replace("\\", "/").split("/")
    return (
        len(parts) >= 2 and parts[0] == "cvs" and ".." not in parts and all(parts)
        and rel.lower().endswith(CV_SUFFIXES) and ":" not in rel
    )


def _check_profile(d: dict, problems: list[str]) -> None:
    cvs = d.get("cvs")
    if not isinstance(cvs, dict) or not cvs:
        problems.append("cvs needs at least one CV, e.g. general: cvs/cv.pdf")
        cvs = {}
    for variant, rel in cvs.items():
        if not _cv_ok(rel):
            problems.append(f"cvs.{variant} must be a .pdf or .docx path inside cvs/, e.g. cvs/cv.pdf")
    scoring = _map(d.get("scoring"))
    _num(problems, scoring.get("digest_min"), "scoring.digest_min", 0, 100)
    _num(problems, scoring.get("strong_min"), "scoring.strong_min", 0, 100)
    lo, hi = scoring.get("digest_min"), scoring.get("strong_min")
    if isinstance(lo, int | float) and isinstance(hi, int | float) and lo > hi:
        problems.append("scoring.digest_min must not be above scoring.strong_min")
    auto = _map(d.get("auto_apply"))
    if "enabled" in auto and not isinstance(auto["enabled"], bool):
        problems.append("auto_apply.enabled must be true or false")
    _num(problems, auto.get("min_fit"), "auto_apply.min_fit", 0, 100)
    _num(problems, auto.get("max_per_day"), "auto_apply.max_per_day", 0, GUARDRAIL_CAPS["apply_per_run"])
    limits = _map(d.get("limits"))
    for key, cap in GUARDRAIL_CAPS.items():
        _num(problems, limits.get(key), f"limits.{key}", 0, cap)
    for key in ("score_batch_per_run", "dedup_days", "close_after_unseen_days"):
        _num(problems, limits.get(key), f"limits.{key}", 0)
    wait = limits.get("linkedin_wait_seconds")
    if wait is not None:
        if not (isinstance(wait, list) and len(wait) == 2 and all(isinstance(w, int | float) and not isinstance(w, bool) for w in wait)):
            problems.append("limits.linkedin_wait_seconds must be [min, max] in seconds")
        elif wait[0] < MIN_LINKEDIN_WAIT_SECONDS or wait[1] < wait[0]:
            problems.append(
                f"limits.linkedin_wait_seconds must start at {MIN_LINKEDIN_WAIT_SECONDS} or more, with max >= min"
            )
    location = _map(d.get("location"))
    for i, p in enumerate(location.get("local_patterns") or []):
        _regex(problems, p, f"location.local_patterns[{i}]")
    for i, b in enumerate(_map(d.get("sources")).get("boards") or []):
        if not isinstance(b, dict) or not b.get("name"):
            problems.append(f"sources.boards[{i}] needs a name and one of greenhouse / lever / comeet")


def _check_roles(d: dict, problems: list[str], cvs: set[str] | None) -> None:
    families = d.get("families")
    if not isinstance(families, dict) or not families:
        problems.append("families needs at least one role family")
        families = {}
    for fam, spec in families.items():
        spec = _map(spec)
        _num(problems, spec.get("priority"), f"families.{fam}.priority", 0, 1)
        if cvs is not None and spec.get("cv") not in cvs:
            problems.append(f"families.{fam}.cv must be one of the CVs in profile.yaml: {', '.join(sorted(cvs)) or '(none)'}")
    for i, rule in enumerate(d.get("rules") or []):
        rule = _map(rule)
        if rule.get("family") not in families:
            problems.append(f"rules[{i}].family {rule.get('family')!r} is not a family above")
        _regex(problems, rule.get("pattern"), f"rules[{i}].pattern")
        if "requires_description" in rule:
            _regex(problems, rule["requires_description"], f"rules[{i}].requires_description")
    for key in ("exclude_always", "exclude_tech"):
        for i, p in enumerate(d.get(key) or []):
            _regex(problems, p, f"{key}[{i}]")
    levels = _map(d.get("levels"))
    if "junior_pattern" in levels:
        _regex(problems, levels["junior_pattern"], "levels.junior_pattern")
    _num(problems, levels.get("junior_penalty"), "levels.junior_penalty", 0, 1)
    for k, v in _map(d.get("prerank_keywords")).items():
        _num(problems, v, f"prerank_keywords.{k}", -1, 1)


def _check_exclusions(d: dict, problems: list[str]) -> None:
    companies = d.get("companies")
    if not isinstance(companies, list):
        problems.append("companies must be a list (it may be empty: [])")
        companies = []
    for i, c in enumerate(companies):
        if not isinstance(c, dict) or not str(c.get("name") or "").strip():
            problems.append(f"companies[{i}] needs a name")
    for i, p in enumerate(d.get("agency_patterns") or []):
        _regex(problems, p, f"agency_patterns[{i}]")


def _check_answers(d: dict, problems: list[str]) -> None:
    if _map(d.get("identity")).get("email"):
        problems.append("identity.email belongs in .env as USER_EMAIL, not in answers.yaml")
    consent = _map(d.get("consent"))
    if "privacy_policy" in consent and not isinstance(consent["privacy_policy"], bool):
        problems.append("consent.privacy_policy must be true or false")


def validate(config_dir: Path, name: str, text: str) -> dict[str, Any]:
    """The parsed file, or ConfigInputError listing every problem."""
    if len(text.encode("utf-8")) > MAX_BYTES:
        raise ConfigInputError([f"config/{name}.yaml is larger than {MAX_BYTES // 1024} KB"])
    try:
        data = yaml.safe_load(text)
    except yaml.YAMLError as e:
        raise ConfigInputError([f"Not valid YAML: {e}"]) from None
    if data is None:
        data = {}
    if not isinstance(data, dict):
        raise ConfigInputError(["The file must be a mapping (key: value lines) at the top level"])
    problems: list[str] = []
    for where, s in _strings(data):
        if EMAIL_RE.search(URL_RE.sub(" ", s)):
            problems.append(f"{where or 'a key'} holds an email address; the only email is USER_EMAIL in .env")
    if name == "profile":
        _check_profile(data, problems)
    elif name == "roles":
        profile = config_dir / "profile.yaml"
        cvs = None
        if profile.exists():
            try:
                cvs = set(_map((yaml.safe_load(profile.read_text(encoding="utf-8")) or {}).get("cvs")))
            except yaml.YAMLError:
                cvs = None
        _check_roles(data, problems, cvs)
    elif name == "exclusions":
        _check_exclusions(data, problems)
    else:
        _check_answers(data, problems)
    if problems:
        raise ConfigInputError(problems)
    return data


# ---- writing ------------------------------------------------------------------------------------------------------
def _yaml() -> YAML:
    y = YAML()
    y.preserve_quotes = True
    y.width = 4096  # never wrap long regexes
    y.indent(mapping=2, sequence=4, offset=2)
    y.representer.add_representer(type(None), lambda r, _: r.represent_scalar("tag:yaml.org,2002:null", "null"))
    return y


def _same(old: Any, new: Any) -> bool:
    if isinstance(old, bool) or isinstance(new, bool):
        return type(old) is type(new) and old == new
    if isinstance(old, dt.date | dt.datetime):
        return old.isoformat() == new
    return old == new and not isinstance(old, dict | list)


def _merge(node: Any, new: Any) -> Any:
    """`new` (plain JSON values) written into the round-trip node, touching only what changed."""
    if isinstance(node, CommentedMap) and isinstance(new, dict):
        for k in [k for k in node if str(k) not in new]:
            del node[k]
        keys = {str(k): k for k in node}
        for k, v in new.items():
            if k in keys:
                node[keys[k]] = _merge(node[keys[k]], v)
            else:
                node[k] = v
        return node
    if isinstance(node, CommentedSeq) and isinstance(new, list):
        for i, v in enumerate(new):
            if i < len(node):
                node[i] = _merge(node[i], v)
            else:
                node.append(v)
        del node[len(new) :]
        return node
    return node if _same(node, new) else new


def _dump(y: YAML, doc: Any) -> str:
    out = io.StringIO()
    y.dump(doc, out)
    return out.getvalue()


def merged_text(text: str, data: dict[str, Any]) -> str:
    """The YAML text with the form's values applied; comments and formatting of unchanged parts are kept.

    ruamel normalizes a few things on output (alignment inside flow mappings, `null` written as nothing). So the file
    is dumped twice, unchanged and changed, and only the lines that differ between those two are taken from the new
    dump; every other line is copied from the original text as it was.
    """
    y = _yaml()
    if not text.strip():
        return _dump(y, CommentedMap(data))
    original = text.replace("\r\n", "\n")
    baseline = _dump(y, y.load(original))
    doc = y.load(original)
    if not isinstance(doc, CommentedMap):
        doc = CommentedMap()
    new = _dump(y, _merge(doc, data))
    old_lines, base_lines, new_lines = original.splitlines(), baseline.splitlines(), new.splitlines()
    if len(old_lines) != len(base_lines):
        return new  # the round trip moved lines around: trust the new dump as a whole
    out: list[str] = []
    for op, i1, i2, j1, j2 in difflib.SequenceMatcher(None, base_lines, new_lines, autojunk=False).get_opcodes():
        out += old_lines[i1:i2] if op == "equal" else new_lines[j1:j2]
    return "\n".join(out) + "\n"


def save(config_dir: Path, name: str, version: str | None, *, text: str | None = None, data: Any = None) -> dict[str, Any]:
    """Validate and write one config file; returns its new state (as read_one)."""
    path = _path(config_dir, name)
    raw = path.read_bytes() if path.exists() else None
    if version != _version(raw):
        raise ConfigConflict(f"config/{name}.yaml changed on disk since you opened it. Reload to see the new version.")
    current = raw.decode("utf-8-sig") if raw is not None else ""
    if text is None:
        if not isinstance(data, dict):
            raise ConfigInputError(["Send the file as text or as a mapping of values"])
        try:
            text = merged_text(current, data)
        except Exception as e:  # ruamel cannot round-trip the current file
            raise ConfigInputError([f"Could not apply the form to config/{name}.yaml ({e}); edit it as YAML instead"]) from None
    elif not isinstance(text, str):
        raise ConfigInputError(["text must be a string"])
    validate(config_dir, name, text)
    newline = "\r\n" if raw is not None and b"\r\n" in raw else "\n"
    body = text.replace("\r\n", "\n")
    if not body.endswith("\n"):
        body += "\n"
    if raw is not None:
        path.with_name(path.name + ".bak").write_bytes(raw)
    tmp = path.with_name(path.name + ".tmp")
    tmp.write_text(body.replace("\n", newline), encoding="utf-8", newline="")
    os.replace(tmp, path)
    return read_one(config_dir, name)
