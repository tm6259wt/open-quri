"""ローカルデータの SQLite を開き、まだ当てていない移行を当てる

移行は migrations/ の NNNN_<内容>.sql で、番号の順に当てる。当てた最後の番号は DB の PRAGMA user_version に持つ。
"""

import sqlite3
from importlib.resources import files
from pathlib import Path

_MIGRATIONS = files(__package__) / "migrations"


def open_database(path: Path) -> sqlite3.Connection:
    """path の DB を開き、まだ当てていない移行を 1 つのトランザクションで当てて、接続を返す

    移行が途中で失敗したら、DB を移行の前のまま残して例外を上げる。
    アプリが知るより新しい版の DB は、書き換えずに断る（古いアプリで新しい形の DB を壊さないため）。
    """
    migrations = sorted(
        (int(entry.name[:4]), entry.read_text(encoding="utf-8"))
        for entry in _MIGRATIONS.iterdir()
        if entry.name.endswith(".sql")
    )
    latest = max((version for version, _ in migrations), default=0)
    conn = sqlite3.connect(path, check_same_thread=False)
    conn.row_factory = sqlite3.Row
    try:
        current = conn.execute("PRAGMA user_version").fetchone()[0]
        if current > latest:
            raise RuntimeError(
                f"新しい版のアプリで作られた DB のため開けません（DB の版 {current}、"
                f"このアプリが知る版 {latest}）。新しい版のアプリを使ってください: {path}"
            )
        conn.execute("PRAGMA foreign_keys = ON")
        # journal_mode はトランザクションの中では変えられないので、移行を当てる前に設定する
        conn.execute("PRAGMA journal_mode = WAL")
        pending = [sql for version, sql in migrations if version > current]
        if pending:
            # user_version もトランザクションの中で書き、移行と一緒に確定・取り消しする
            conn.executescript(
                "BEGIN;\n" + "\n".join(pending) + f"\nPRAGMA user_version = {latest};\nCOMMIT;"
            )
    except Exception:
        conn.rollback()
        conn.close()
        raise
    return conn
