from urllib.parse import unquote, urlsplit

from jobhunter import dbsetup


def test_admin_url_pooler_swaps_role_keeps_ref_host_and_tls():
    app = "postgresql://jobhunter_app.abcref:app%40pw@aws-0-eu.pooler.supabase.com:5432/postgres?sslmode=require"
    url = dbsetup.admin_url(app, "adm:in/p@ss")
    parts = urlsplit(url)
    assert parts.username == "postgres.abcref"
    assert unquote(parts.password or "") == "adm:in/p@ss"
    assert parts.hostname == "aws-0-eu.pooler.supabase.com" and parts.port == 5432
    assert parts.path == "/postgres" and parts.query == "sslmode=require"
    assert "app%40pw" not in url


def test_admin_url_direct_host_uses_plain_postgres():
    url = dbsetup.admin_url("postgresql://jobhunter_app:x@db.example.test/postgres", "pw")
    assert urlsplit(url).username == "postgres"


def test_migration_files_are_ordered_and_named(tmp_path):
    for name in ("20260102000000_second.sql", "20260101000000_first.sql", "notes.sql", "README.md"):
        (tmp_path / name).write_text("SELECT 1;", encoding="utf-8")
    assert [(v, n) for v, n, _ in dbsetup.migration_files(tmp_path)] == [
        ("20260101000000", "first"),
        ("20260102000000", "second"),
    ]


def test_repo_migrations_are_found():
    assert dbsetup.migration_files()  # the real supabase/migrations folder


class _Cur:
    def __init__(self, log, applied):
        self.log, self.applied, self.rows = log, applied, []

    def execute(self, sql, params=None):
        self.log.append((sql, params))
        if sql.startswith("SELECT version"):
            self.rows = [(v,) for v in self.applied]

    def fetchall(self):
        return self.rows

    def __enter__(self):
        return self

    def __exit__(self, *_):
        return False


class _Tx:
    def __enter__(self):
        return self

    def __exit__(self, *_):
        return False


class _Conn:
    def __init__(self, applied):
        self.log, self.applied = [], applied

    def transaction(self):
        return _Tx()

    def cursor(self):
        return _Cur(self.log, self.applied)


def test_apply_migrations_runs_only_unrecorded_ones(tmp_path):
    (tmp_path / "20260101000000_old.sql").write_text("SELECT 'old';", encoding="utf-8")
    (tmp_path / "20260102000000_new.sql").write_text("SELECT 'new' -- 50% ?", encoding="utf-8")
    conn = _Conn(applied=["20260101000000"])
    out = list(dbsetup.apply_migrations(conn, dbsetup.migration_files(tmp_path)))
    assert out == ["Applied 20260102000000_new.sql"]
    ran = [sql for sql, _ in conn.log]
    assert "SELECT 'new' -- 50% ?" in ran and "SELECT 'old';" not in ran
    insert = next(p for sql, p in conn.log if sql.startswith("INSERT INTO supabase_migrations"))
    assert insert == ("20260102000000", "new", ["SELECT 'new' -- 50% ?"])


def test_apply_migrations_up_to_date(tmp_path):
    (tmp_path / "20260101000000_old.sql").write_text("SELECT 1;", encoding="utf-8")
    conn = _Conn(applied=["20260101000000"])
    assert list(dbsetup.apply_migrations(conn, dbsetup.migration_files(tmp_path))) == ["Tables: up to date"]
