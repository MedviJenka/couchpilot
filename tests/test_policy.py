import json

from couchpilot import policy


def test_payload_carries_cap_and_fixture_exclusions(settings):
    p = policy.payload(settings)
    assert p["max_apps_per_company_30d"] == settings.limits["max_apps_per_company_30d"]
    by_name = {e["name"]: e for e in p["excluded"]}
    assert set(by_name) == {"Initech", "Globex"}
    # Compact aliases are normalized (suffixes like Ltd / Tech dropped) with spaces removed, as Filters matches them:
    # "Ini Tech" becomes "ini".
    assert by_name["Initech"]["compact"] == ["ini", "initech"]
    assert by_name["Globex"]["compact"] == ["globex"]
    assert sorted(by_name["Initech"]["local"]) == ["איני טק", "איניטק"]
    assert by_name["Globex"]["local"] == ["גלובקס"]  # the old hebrew_aliases key still counts


class _Conn:
    def __init__(self):
        self.calls, self.committed = [], False

    def execute(self, sql, params=()):
        self.calls.append((sql, params))

    def commit(self):
        self.committed = True


def test_push_sends_one_parameterized_call_and_commits(settings):
    conn = _Conn()
    policy.push(conn, settings)
    [(sql, (cap, excluded))] = conn.calls
    assert sql == "SELECT couchpilot.set_policy(?, ?::jsonb)"
    assert cap == settings.limits["max_apps_per_company_30d"]
    assert json.loads(excluded) == policy.payload(settings)["excluded"]
    assert conn.committed


def test_push_sql_quotes_the_json(settings):
    sql = policy.push_sql(settings)
    assert sql.startswith(f"SELECT couchpilot.set_policy({settings.limits['max_apps_per_company_30d']}, '[")
    assert sql.endswith("]'::jsonb)")
