"""ローカルデータの DB を開くときに移行を当てるテスト"""

import sqlite3
from collections.abc import Callable, Iterator
from contextlib import closing
from pathlib import Path

import pytest

from quri_desktop_backend.storage import database
from quri_desktop_backend.storage.database import open_database


@pytest.fixture
def use_migrations(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Callable[..., None]:
    """アプリが持つ移行を、渡した SQL を 0001 から順に並べた移行に差し替える関数を返す"""
    directory = tmp_path / "migrations"
    directory.mkdir()
    monkeypatch.setattr(database, "_MIGRATIONS", directory)

    def use(*sqls: str) -> None:
        for number, sql in enumerate(sqls, start=1):
            (directory / f"{number:04d}_step.sql").write_text(sql, encoding="utf-8")

    return use


@pytest.fixture
def path(tmp_path: Path) -> Path:
    return tmp_path / "db.sqlite"


def _tables(path: Path) -> set[str]:
    with closing(sqlite3.connect(path)) as conn:
        rows = conn.execute(
            "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'"
        )
        return {row[0] for row in rows}


def _user_version(path: Path) -> int:
    with closing(sqlite3.connect(path)) as conn:
        return conn.execute("PRAGMA user_version").fetchone()[0]


def _open_and_close(path: Path) -> None:
    open_database(path).close()


def test_new_db_gets_every_migration_and_latest_version(
    use_migrations: Callable[..., None], path: Path
) -> None:
    """新しい DB には移行をすべて当て、版を最後の移行の番号にする"""
    use_migrations("CREATE TABLE a (x TEXT);", "CREATE TABLE b (y TEXT);")

    _open_and_close(path)

    assert _tables(path) == {"a", "b"}
    assert _user_version(path) == 2


def test_reopening_keeps_data_without_reapplying_migrations(
    use_migrations: Callable[..., None], path: Path
) -> None:
    """開き直しても当てた移行は繰り返さず、データが残る"""
    use_migrations("CREATE TABLE a (x TEXT);", "CREATE TABLE b (y TEXT);")
    with closing(open_database(path)) as conn:
        conn.execute("INSERT INTO a (x) VALUES ('残る')")
        conn.commit()

    with closing(open_database(path)) as conn:
        rows = conn.execute("SELECT x FROM a").fetchall()

    assert [row["x"] for row in rows] == ["残る"]
    assert _user_version(path) == 2


def test_older_db_gets_only_pending_migrations(
    use_migrations: Callable[..., None], path: Path
) -> None:
    """前の版の DB には、まだ当てていない移行だけを当てる"""
    use_migrations("CREATE TABLE a (x TEXT);")
    with closing(open_database(path)) as conn:
        conn.execute("INSERT INTO a (x) VALUES ('残る')")
        conn.commit()

    use_migrations("CREATE TABLE a (x TEXT);", "ALTER TABLE a ADD COLUMN y TEXT DEFAULT '足した';")
    with closing(open_database(path)) as conn:
        rows = conn.execute("SELECT x, y FROM a").fetchall()

    assert [tuple(row) for row in rows] == [("残る", "足した")]
    assert _user_version(path) == 2


def test_newer_db_is_refused_and_left_unchanged(
    use_migrations: Callable[..., None], path: Path
) -> None:
    """アプリより新しい版の DB は開かずに、そのまま残す"""
    use_migrations("CREATE TABLE a (x TEXT);")
    with closing(sqlite3.connect(path)) as conn:
        conn.execute("CREATE TABLE newer (z TEXT)")
        conn.execute("PRAGMA user_version = 2")
        conn.commit()
    before = path.read_bytes()

    with pytest.raises(RuntimeError):
        open_database(path)

    assert path.read_bytes() == before


def test_failed_migration_leaves_db_unchanged(
    use_migrations: Callable[..., None], path: Path
) -> None:
    """移行の途中で失敗したら、どの移行も当てずに例外を上げる"""
    use_migrations(
        "CREATE TABLE a (x TEXT);",
        "CREATE TABLE b (y TEXT);\nINSERT INTO missing (z) VALUES ('失敗');",
    )

    with pytest.raises(sqlite3.Error):
        open_database(path)

    assert _tables(path) == set()
    assert _user_version(path) == 0


@pytest.fixture
def app_db(path: Path) -> Iterator[sqlite3.Connection]:
    """アプリが持つ移行で開いた DB"""
    with closing(open_database(path)) as conn:
        yield conn


def test_opened_db_enforces_foreign_keys(app_db: sqlite3.Connection) -> None:
    """アプリの移行で開いた DB は外部キーの制約を守る"""
    with pytest.raises(sqlite3.IntegrityError):
        app_db.execute(
            "INSERT INTO sequences (external_id, thread_id, created_at) VALUES (?, ?, ?)",
            ("seq", 999, "2026-12-07T00:00:00+00:00"),
        )
