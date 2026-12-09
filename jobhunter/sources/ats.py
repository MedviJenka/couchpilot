"""Public job-board endpoints: Comeet company pages, Greenhouse and Lever APIs, plus single-job description fetchers."""

from __future__ import annotations

import json
import logging
import re
from concurrent.futures import ThreadPoolExecutor
from typing import Any

import httpx

from ..models import RawJob
from ..text import html_to_text
from ..urls import detect_ats

log = logging.getLogger(__name__)

# Built-in "this is in my country" patterns, chosen with profile.yaml `location.preset`. Other countries use
# `location.local_patterns` (the country name itself always counts).
PRESETS: dict[str, dict[str, Any]] = {
    "israel": {
        "country": "Israel",
        "country_codes": ("IL",),
        "patterns": (
            r"israel|\bisr\b|tel[- ]?aviv|\btlv\b|herzliy?a|haifa|jerusalem|petah|petach|ramat[- ]gan|netanya|"
            r"be'?er[- ]?sheva|beersheba|ra'?anana|rehovot|yokneam|caesarea|hod hasharon|kfar saba|rosh ha'?ayin|ashdod|"
            r"ashkelon|kiryat|modi'?in|airport city|\blod\b|rishon|holon|bnei brak|givatayim|or yehuda|yavne|matam|"
            r"ישראל|תל אביב|הרצליה|חיפה|ירושלים|פתח תקווה|רמת גן|נתניה|באר שבע|רעננה|רחובות|יקנעם|אשדוד|אשקלון",
        ),
        "linkedin_geo_urn": "101620260",
    },
}
_NEVER = re.compile(r"(?!x)x")
_JS_VAR = r"{name}\s*=\s*(\{{.*?\}}|\[.*?\]);\s*\n"


def _local_regex(patterns: list[str] | tuple[str, ...]) -> re.Pattern[str]:
    parts = [p for p in patterns if p and p.strip()]
    return re.compile("|".join(f"(?:{p})" for p in parts), re.I) if parts else _NEVER


# Module-level locale, set once per run by `configure()` (pipeline.discover). The default is the Israel preset.
_LOCAL: re.Pattern[str] = _local_regex(PRESETS["israel"]["patterns"])
COUNTRY_CODES: tuple[str, ...] = PRESETS["israel"]["country_codes"]


def _preset_name(loc: dict[str, Any]) -> str | None:
    name = loc.get("preset")
    if name is None and not loc.get("country") and not loc.get("local_patterns"):
        return "israel"  # legacy profile.yaml from before presets
    return str(name).lower() if name else None


def country_name(location: dict[str, Any] | None) -> str | None:
    """The user's country for display: `location.country`, else the preset's."""
    loc = location or {}
    return (loc.get("country") or "").strip() or PRESETS.get(_preset_name(loc) or "", {}).get("country")


def linkedin_geo_urn(location: dict[str, Any] | None) -> str | None:
    loc = location or {}
    return str(loc["linkedin_geo_urn"]) if loc.get("linkedin_geo_urn") else PRESETS.get(_preset_name(loc) or "", {}).get("linkedin_geo_urn")


def locale_from(location: dict[str, Any] | None) -> tuple[re.Pattern[str], tuple[str, ...]]:
    """(local pattern, ISO country codes) for profile.yaml `location`.

    A profile without `country` and `preset` is a legacy one and means the Israel preset.
    """
    loc = location or {}
    preset_name = _preset_name(loc)
    preset = PRESETS.get(preset_name, {}) if preset_name else {}
    if preset_name and not preset:
        raise ValueError(f"location.preset {preset_name!r} is unknown (built-in: {', '.join(PRESETS)}); use local_patterns")
    patterns = [*preset.get("patterns", ()), *(loc.get("local_patterns") or [])]
    if country := (loc.get("country") or "").strip():
        patterns.append(r"\b" + re.escape(country) + r"\b")
    codes = tuple(c.upper() for c in (loc.get("country_codes") or preset.get("country_codes") or ()))
    return _local_regex(patterns), codes


def configure(location: dict[str, Any] | None) -> None:
    """Set the home-country pattern, country codes and accepted remote regions from profile.yaml `location`."""
    global _LOCAL, COUNTRY_CODES, REMOTE_REGIONS
    _LOCAL, COUNTRY_CODES = locale_from(location)
    REMOTE_REGIONS = tuple((location or {}).get("remote_regions", REMOTE_REGIONS))


def is_local(*parts: str | None) -> bool:
    """The location text names the user's own country (or one of its cities)."""
    return any(p and _LOCAL.search(p) for p in parts)


is_israel = is_local  # the old name, from when Israel was the only country


def _home_country(code: str | None) -> bool:
    return bool(code) and code.upper() in COUNTRY_CODES


# Remote jobs abroad are kept when their location names one of the regions in
# profile.yaml `location.remote_regions` (worldwide, usa, europe).
_REMOTE = re.compile(r"\b(?:remote|anywhere|work from home|wfh|distributed)\b", re.I)
_REGIONS = {
    "worldwide": re.compile(r"\b(?:anywhere|worldwide|world[- ]wide|global|international)\b|^\W*remote\W*$", re.I),
    "usa": re.compile(
        r"\bus\b|\bu\.s\.?|\busa\b|united states|north america|\bamericas?\b|new york|\bnyc\b|san francisco|"
        r"\bsf\b|bay area|california|boston|seattle|austin|chicago|denver|atlanta|miami|los angeles|washington|texas",
        re.I,
    ),
    "europe": re.compile(
        r"\b(?:europe|emea|eu|cet|uk|united kingdom|england|london|ireland|dublin|germany|berlin|munich|"
        r"france|paris|netherlands|amsterdam|spain|madrid|barcelona|portugal|lisbon|poland|warsaw|krakow|romania|"
        r"bucharest|czech|prague|austria|vienna|switzerland|zurich|belgium|brussels|sweden|stockholm|denmark|"
        r"copenhagen|norway|finland|helsinki|italy|milan|greece|athens|cyprus|bulgaria|sofia|ukraine|estonia|"
        r"latvia|lithuania|hungary|budapest|serbia|croatia|slovakia|slovenia)\b",
        re.I,
    ),
}
REMOTE_REGIONS: tuple[str, ...] = ("worldwide", "usa", "europe")


def is_remote_region(workplace: str | None, *parts: str | None, regions: tuple[str, ...] | None = None) -> bool:
    """A remote job whose location text names one of the accepted regions."""
    text = " ".join(p for p in parts if p).strip()
    remote = bool(workplace and "remote" in workplace.lower()) or bool(_REMOTE.search(text))
    if not remote:
        return False
    if not text:
        text = "remote"  # remote with no location given: treat as worldwide
    return any(_REGIONS[r].search(text) for r in (regions if regions is not None else REMOTE_REGIONS) if r in _REGIONS)


def location_ok(workplace: str | None, *parts: str | None) -> bool:
    return is_local(*parts) or is_remote_region(workplace, *parts)


def _js_json(page: str, name: str) -> Any:
    m = re.search(_JS_VAR.format(name=name), page, re.S)
    if not m:
        return None
    try:
        return json.loads(m.group(1))
    except json.JSONDecodeError:
        return None


# ---- Comeet ---------------------------------------------------------------------------------------
def _comeet_description(position: dict[str, Any]) -> str:
    details = (position.get("custom_fields") or {}).get("details") or []
    parts = []
    for d in details:
        value = html_to_text(d.get("value"))
        if value:
            parts.append(f"{d.get('name', '')}:\n{value}" if d.get("name") else value)
    return "\n\n".join(parts)


def _comeet_location(position: dict[str, Any]) -> tuple[str | None, str | None]:
    loc = position.get("location") or {}
    return loc.get("city") or loc.get("name"), loc.get("country")


def comeet_position_to_job(position: dict[str, Any], company: str) -> RawJob | None:
    url = position.get("url_comeet_hosted_page") or position.get("url_active_page")
    if not url or position.get("is_internal"):
        return None
    city, country = _comeet_location(position)
    loc = position.get("location") or {}
    workplace = position.get("workplace_type") or ("Remote" if loc.get("is_remote") else None)
    if country and not _home_country(country) and not location_ok(workplace, city, loc.get("name"), country):
        return None
    li = position.get("linkedin_job_posting_id")
    return RawJob(
        source="comeet",
        company=company,
        title=position.get("name", "").strip(),
        url=url,
        city=city,
        workplace=workplace,
        description=_comeet_description(position) or None,
        apply_url=url,
        linkedin_id=str(li) if li else None,
    )


def fetch_comeet_company(client: httpx.Client, comeet_id: str, company: str) -> list[RawJob]:
    r = client.get(f"https://www.comeet.com/jobs/{comeet_id}")
    if r.status_code != 200:
        return []
    positions = _js_json(r.text, "COMPANY_POSITIONS_DATA") or []
    return [j for p in positions if (j := comeet_position_to_job(p, company))]


def fetch_comeet_position(client: httpx.Client, url: str) -> dict[str, Any] | None:
    r = client.get(url)
    if r.status_code != 200:
        return {"closed": True} if r.status_code in (404, 410) else None
    pos = _js_json(r.text, "POSITION_DATA")
    if not pos:
        return None
    city, _ = _comeet_location(pos)
    return {
        "description": _comeet_description(pos),
        "workplace": pos.get("workplace_type"),
        "city": city,
        "apply_url": pos.get("url_comeet_hosted_page") or url,
    }


# ---- Greenhouse -----------------------------------------------------------------------------------
def fetch_greenhouse_board(client: httpx.Client, token: str, company: str) -> list[RawJob]:
    r = client.get(f"https://boards-api.greenhouse.io/v1/boards/{token}/jobs", params={"content": "true"})
    if r.status_code != 200:
        return []
    jobs = []
    for j in r.json().get("jobs", []):
        loc = (j.get("location") or {}).get("name", "")
        offices = " ".join(o.get("name", "") + " " + (o.get("location") or "") for o in j.get("offices", []))
        # Offices list every site a company has, so a remote region is read from the job's own location only.
        if not (is_local(loc, offices) or is_remote_region(None, loc)):
            continue
        jobs.append(
            RawJob(
                source="greenhouse",
                company=company,
                title=j.get("title", "").strip(),
                url=j.get("absolute_url", ""),
                city=loc,
                workplace="Remote" if not is_local(loc, offices) else None,
                description=html_to_text(j.get("content")) or None,
                apply_url=j.get("absolute_url"),
            )
        )
    return [j for j in jobs if j.url]


def fetch_greenhouse_job(client: httpx.Client, url: str) -> dict[str, Any] | None:
    m = re.search(r"greenhouse\.io/(?:embed/job_app\?for=)?([\w-]+)/jobs/(\d+)", url) or re.search(
        r"for=([\w-]+).*?token=(\d+)", url
    )
    if not m:
        return None
    r = client.get(f"https://boards-api.greenhouse.io/v1/boards/{m.group(1)}/jobs/{m.group(2)}")
    if r.status_code != 200:
        return {"closed": True} if r.status_code == 404 else None
    j = r.json()
    return {"description": html_to_text(j.get("content")), "city": (j.get("location") or {}).get("name"), "apply_url": url}


# ---- Lever ----------------------------------------------------------------------------------------
def _lever_description(p: dict[str, Any]) -> str:
    parts = [p.get("descriptionPlain") or ""]
    for lst in p.get("lists", []):
        parts.append(f"{lst.get('text', '')}:\n{html_to_text(lst.get('content'))}")
    parts.append(p.get("additionalPlain") or "")
    return "\n\n".join(x.strip() for x in parts if x and x.strip())


def lever_posting_to_job(p: dict[str, Any], company: str) -> RawJob | None:
    cats = p.get("categories") or {}
    loc = cats.get("location") or ""
    all_locs = " ".join(cats.get("allLocations") or [])
    if not _home_country(p.get("country")) and not location_ok(p.get("workplaceType"), loc, all_locs):
        return None
    return RawJob(
        source="lever",
        company=company,
        title=p.get("text", "").strip(),
        url=p.get("hostedUrl", ""),
        city=loc,
        workplace=p.get("workplaceType"),
        description=_lever_description(p) or None,
        apply_url=p.get("applyUrl") or p.get("hostedUrl"),
    )


def fetch_lever_board(client: httpx.Client, lever_id: str, company: str) -> list[RawJob]:
    r = client.get(f"https://api.lever.co/v0/postings/{lever_id}", params={"mode": "json"})
    if r.status_code != 200:
        return []
    return [j for p in r.json() if (j := lever_posting_to_job(p, company)) and j.url]


def fetch_lever_job(client: httpx.Client, url: str) -> dict[str, Any] | None:
    m = re.search(r"jobs\.lever\.co/([^/]+)/([0-9a-f-]{36})", url)
    if not m:
        return None
    r = client.get(f"https://api.lever.co/v0/postings/{m.group(1)}/{m.group(2)}", params={"mode": "json"})
    if r.status_code != 200:
        return {"closed": True} if r.status_code == 404 else None
    p = r.json()
    return {
        "description": _lever_description(p),
        "workplace": p.get("workplaceType"),
        "city": (p.get("categories") or {}).get("location"),
        "apply_url": p.get("applyUrl") or p.get("hostedUrl"),
    }


# ---- generic --------------------------------------------------------------------------------------
def fetch_ldjson_job(client: httpx.Client, url: str) -> dict[str, Any] | None:
    r = client.get(url)
    if r.status_code != 200:
        return {"closed": True} if r.status_code in (404, 410) else None
    for block in re.findall(r'<script[^>]+application/ld\+json[^>]*>(.*?)</script>', r.text, re.S | re.I):
        try:
            data = json.loads(block.strip())
        except json.JSONDecodeError:
            continue
        for item in data if isinstance(data, list) else [data]:
            if isinstance(item, dict) and item.get("@type") == "JobPosting":
                return {"description": html_to_text(item.get("description")), "apply_url": url}
    return None


def fetch_description(client: httpx.Client, url: str) -> dict[str, Any] | None:
    """Description and metadata for one job URL without a browser. None = unknown, {'closed': True} = gone."""
    ats = detect_ats(url)
    if ats == "linkedin":
        return None  # read in the browser by Claude (Playwright MCP)
    if ats == "comeet":
        return fetch_comeet_position(client, url)
    if ats == "lever":
        return fetch_lever_job(client, url)
    if ats == "greenhouse":
        return fetch_greenhouse_job(client, url)
    return fetch_ldjson_job(client, url)


# ---- all boards -----------------------------------------------------------------------------------
def board_companies(boards: list[dict[str, Any]] | None) -> list[dict[str, Any]]:
    """profile.yaml `sources.boards` ({name, greenhouse|lever|comeet}) as the company dicts fetch_boards reads."""
    out = []
    for b in boards or []:
        if not isinstance(b, dict) or not b.get("name"):
            continue
        c = {"name": b["name"], "comeetId": b.get("comeet"), "greenhouseId": b.get("greenhouse"), "leverId": b.get("lever")}
        if c["comeetId"] or c["greenhouseId"] or c["leverId"]:
            out.append(c)
    return out


def fetch_boards(client: httpx.Client, companies: list[dict[str, Any]], workers: int = 6) -> list[RawJob]:
    def one(c: dict[str, Any]) -> list[RawJob]:
        name = c.get("name", "")
        out: list[RawJob] = []
        try:
            if c.get("comeetId"):
                out += fetch_comeet_company(client, c["comeetId"], name)
            if c.get("greenhouseId"):
                out += fetch_greenhouse_board(client, c["greenhouseId"], name)
            if c.get("leverId"):
                out += fetch_lever_board(client, c["leverId"], name)
        except (httpx.HTTPError, ValueError) as e:
            log.warning("board fetch failed for %s: %s", name, e)
        return out

    with ThreadPoolExecutor(max_workers=workers) as pool:
        return [job for batch in pool.map(one, companies) for job in batch]
