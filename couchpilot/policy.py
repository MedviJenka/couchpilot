"""The limits and exclusions the remote dashboard enforces, copied from config/*.yaml into couchpilot.policy.

public.couchpilot_decide cannot read the YAML files, so `couchpilot db setup` pushes them with
couchpilot.set_policy (supabase/migrations/20261211000000_couchpilot_policy.sql).
"""

from __future__ import annotations

import json
from typing import Any

from .config import Settings
from .filters import Filters


def payload(settings: Settings) -> dict[str, Any]:
    return {
        "max_apps_per_company_30d": int(settings.limits["max_apps_per_company_30d"]),
        "excluded": [
            {"name": ex.name, "compact": list(ex.compact_aliases), "local": list(ex.local_aliases)}
            for ex in Filters(settings).excluded
        ],
    }


def _args(settings: Settings) -> tuple[int, str]:
    p = payload(settings)
    return p["max_apps_per_company_30d"], json.dumps(p["excluded"], ensure_ascii=False)


def push(conn: Any, settings: Settings) -> None:
    """Store the policy through the app login (a PgConnection); psycopg errors reach the caller."""
    conn.execute("SELECT couchpilot.set_policy(?, ?::jsonb)", _args(settings))
    conn.commit()


def push_sql(settings: Settings) -> str:
    """The same call as literal SQL, for `db setup`'s admin query (which takes no parameters)."""
    from .supabase_cli import literal

    cap, excluded = _args(settings)
    return f"SELECT couchpilot.set_policy({cap}, {literal(excluded)}::jsonb)"
