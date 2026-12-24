"""移行のファイルを守るテスト（番号の並び、migrations.sum の控え、schema.sql とのずれ）

migrations.sum を作り直すときだけ、UPDATE_MIGRATIONS_SUM=1 uv run pytest tests/test_migrations.py を実行する。
"""

import os
import re
import sqlite3
from contextlib import closing
from hashlib import sha256
from pathlib import Path

import pytest

from quri_desktop_backend.storage import database
from quri_desktop_backend.storage.database import open_database

STORAGE_DIR = Path(database.__file__).parent
MIGRATIONS_DIR = STORAGE_DIR / "migrations"
SUM_FILE = STORAGE_DIR / "migrations.sum"
SCHEMA_FILE = STORAGE_DIR / "schema.sql"
MIGRATION_NAME = re.compile(r"^\d{4}_[a-z0-9_]+\.sql$")
SQL_TOKEN = re.compile(r"""--[^\n]*|/\*.*?\*/|'(?:[^']|'')*'|"(?:[^"]|"")*"|\w+|\s+|.""", re.DOTALL)


def _migration_files() -> list[Path]:
    return sorted(MIGRATIONS_DIR.glob("*.sql"), key=lambda file: file.name)


def test_migration_files_are_numbered_consecutively_from_one() -> None:
    """移行のファイル名は 4 桁の番号と内容で、1 から欠けも重なりもなく並ぶ"""
    names = [file.name for file in _migration_files()]

    assert names
    assert [name for name in names if not MIGRATION_NAME.match(name)] == []
    assert [int(name[:4]) for name in names] == list(range(1, len(names) + 1))


def test_migrations_sum_lists_every_migration_hash() -> None:
    """migrations.sum は移行のファイルとそのハッシュをすべて並べる"""
    expected = "".join(
        f"{sha256(file.read_bytes()).hexdigest()}  {file.name}\n" for file in _migration_files()
    )
    if os.environ.get("UPDATE_MIGRATIONS_SUM") == "1":
        SUM_FILE.write_text(expected, encoding="utf-8")
        return

    assert SUM_FILE.read_text(encoding="utf-8") == expected, (
        "移行のファイルが migrations.sum と合いません。main に入った移行は書き換えず、次の番号で直します。"
        "まだ入っていない移行を直したときだけ、UPDATE_MIGRATIONS_SUM=1 uv run pytest "
        "tests/test_migrations.py で作り直して一緒にコミットします"
    )


def _tokens(sql: str) -> tuple[str, ...]:
    """SQL を、空白とコメントを除いた語に分ける。ALTER TABLE … RENAME が名前に付ける引用符は外す"""
    return tuple(
        re.sub(r'^"(\w+)"$', r"\1", token)
        for token in SQL_TOKEN.findall(sql)
        if not token.isspace() and not token.startswith(("--", "/*"))
    )


def _table_structure(sql: str) -> tuple[list[tuple[str, ...]], tuple[str, ...]]:
    """CREATE TABLE の文を、列と制約の宣言（順は見ない）と、表のオプションに分ける"""
    tokens = _tokens(sql)
    declarations: list[tuple[str, ...]] = []
    depth = 0
    start = tokens.index("(") + 1
    for position, token in enumerate(tokens):
        if token == "(":
            depth += 1
        elif token == ")":
            depth -= 1
        if (depth == 1 and token == ",") or (depth == 0 and token == ")"):
            declarations.append(tokens[start:position])
            start = position + 1
        if depth == 0 and token == ")":
            break
    return sorted(declarations), tokens[start:]


def _structure(conn: sqlite3.Connection) -> dict[tuple[str, str], object]:
    """DB の形を、表・索引・トリガー・ビューの宣言で表す

    PRAGMA は AUTOINCREMENT・CHECK・COLLATE・索引の条件を返さないので、sqlite_master の文を比べる。
    ALTER TABLE で足した列は表の最後に付くが、schema.sql では読みやすい位置に書けるよう、列の順は見ない。
    """
    rows = conn.execute(
        "SELECT type, name, sql FROM sqlite_master"
        " WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%'"
    )
    return {
        (kind, name): _table_structure(sql) if kind == "table" else _tokens(sql)
        for kind, name, sql in rows
    }


def _structure_of(sql: str) -> dict[tuple[str, str], object]:
    with closing(sqlite3.connect(":memory:")) as conn:
        conn.executescript(sql)
        return _structure(conn)


def test_schema_sql_matches_migrated_db(tmp_path: Path) -> None:
    """schema.sql は移行をすべて当てた DB と同じ形"""
    path = tmp_path / "db.sqlite"
    open_database(path).close()

    with closing(sqlite3.connect(path)) as migrated:
        assert _structure_of(SCHEMA_FILE.read_text(encoding="utf-8")) == _structure(migrated)


@pytest.mark.parametrize(
    ("declared", "migrated"),
    [
        pytest.param(
            "CREATE TABLE notes (id INTEGER PRIMARY KEY);",
            "CREATE TABLE notes (id INTEGER PRIMARY KEY, body TEXT);",
            id="column",
        ),
        pytest.param(
            "CREATE TABLE notes (id INTEGER PRIMARY KEY);",
            "CREATE TABLE notes (id INTEGER PRIMARY KEY AUTOINCREMENT);",
            id="autoincrement",
        ),
        pytest.param(
            "CREATE TABLE notes (body TEXT);",
            "CREATE TABLE notes (body TEXT CHECK (body <> ''));",
            id="check",
        ),
        pytest.param(
            "CREATE TABLE notes (body TEXT);",
            "CREATE TABLE notes (body TEXT COLLATE NOCASE);",
            id="collation",
        ),
        pytest.param(
            "CREATE TABLE notes (id INTEGER PRIMARY KEY);",
            "CREATE TABLE notes (id INTEGER PRIMARY KEY) STRICT;",
            id="table_option",
        ),
        pytest.param(
            "CREATE TABLE notes (body TEXT); CREATE INDEX i ON notes (body) WHERE body <> 'a';",
            "CREATE TABLE notes (body TEXT); CREATE INDEX i ON notes (body) WHERE body <> 'b';",
            id="partial_index_condition",
        ),
    ],
)
def test_structure_comparison_detects_difference(declared: str, migrated: str) -> None:
    """形の比べ方は、列だけでなく、制約・表のオプション・索引の条件の違いも見つける"""
    assert _structure_of(declared) != _structure_of(migrated)


@pytest.mark.parametrize(
    ("declared", "migrated"),
    [
        pytest.param(
            "CREATE TABLE notes (\n  id INTEGER PRIMARY KEY, -- 番号\n  body TEXT, tag TEXT\n);",
            "CREATE TABLE notes (id INTEGER PRIMARY KEY, tag TEXT);"
            "ALTER TABLE notes ADD COLUMN body TEXT;",
            id="added_column",
        ),
        pytest.param(
            "CREATE TABLE notes (id INTEGER PRIMARY KEY);"
            "CREATE TABLE tags (note_id INTEGER REFERENCES notes(id));",
            "CREATE TABLE memos (id INTEGER PRIMARY KEY);"
            "CREATE TABLE tags (note_id INTEGER REFERENCES memos(id));"
            "ALTER TABLE memos RENAME TO notes;",
            id="renamed_table",
        ),
    ],
)
def test_structure_comparison_ignores_how_schema_was_reached(declared: str, migrated: str) -> None:
    """形の比べ方は、移行で変えた形と最初から書いた形を、書き方や列の順が違っても同じと見る"""
    assert _structure_of(declared) == _structure_of(migrated)
