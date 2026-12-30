"""chat.sqlite - チャット永続化データベース。

スレッド、シーケンス、メッセージ、ユーザー設定を格納する単一ユーザー向けの軽量DB。
既存の会話を残したまま、起動時に足りない表を作る。
"""

import sqlite3
from pathlib import Path

_CHAT_SCHEMA_DDL = """
CREATE TABLE IF NOT EXISTS user_settings (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    display_locale TEXT NOT NULL DEFAULT 'ja',
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE TABLE IF NOT EXISTS threads (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    external_id TEXT NOT NULL UNIQUE,
    title TEXT NOT NULL DEFAULT '',
    scope TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    -- 現在表示中の枝の末端 sequence（内部 id）。空スレッドだけが NULL。
    current_leaf_sequence_id INTEGER REFERENCES sequences(id)
);

CREATE TABLE IF NOT EXISTS sequences (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    external_id TEXT NOT NULL UNIQUE,
    thread_id INTEGER NOT NULL REFERENCES threads(id),
    trace_steps TEXT,
    created_at TEXT NOT NULL,
    -- メッセージ編集バージョン分岐のツリー構造（FK は内部 id・自己参照）。
    -- parent: 直前のやりとり。同じ親を持つ sequence 同士が編集による兄弟バージョン。
    -- active_child: その分岐点で最後に開いた子（ページ位置の保持）。
    parent_sequence_id INTEGER REFERENCES sequences(id),
    active_child_sequence_id INTEGER REFERENCES sequences(id),
    updated_at TEXT
);

CREATE TABLE IF NOT EXISTS messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    external_id TEXT NOT NULL UNIQUE,
    sequence_id INTEGER NOT NULL REFERENCES sequences(id),
    role TEXT NOT NULL,
    content TEXT NOT NULL DEFAULT '',
    citations TEXT,
    msg_references TEXT,
    sent_at TEXT NOT NULL,
    feedback_type TEXT
);

-- 行がなければ未作成、本文が NULL なら問いを出さないと決めた。
CREATE TABLE IF NOT EXISTS passage_questions (
    message_id INTEGER PRIMARY KEY REFERENCES messages(id),
    text TEXT
);

CREATE TABLE IF NOT EXISTS message_focus (
    message_id INTEGER PRIMARY KEY REFERENCES messages(id),
    material_id TEXT NOT NULL,
    page_number INTEGER NOT NULL,
    text TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS message_region_focus (
    message_id INTEGER PRIMARY KEY REFERENCES messages(id),
    material_id TEXT NOT NULL,
    page_number INTEGER NOT NULL,
    box_left REAL NOT NULL,
    box_top REAL NOT NULL,
    width REAL NOT NULL,
    height REAL NOT NULL
);
"""

# 既存の文の表を作り直さず、どちらの表から書いても一つの質問に一つだけ残す。
_CHAT_SCHEMA_DDL += "".join(
    f"""
CREATE TRIGGER IF NOT EXISTS {table}_exclusive_{event}
BEFORE {event} ON {table}
WHEN EXISTS (SELECT 1 FROM {other} WHERE message_id = NEW.message_id)
BEGIN
    SELECT RAISE(ABORT, 'message already has a focus');
END;
"""
    for table, other in (
        ("message_focus", "message_region_focus"),
        ("message_region_focus", "message_focus"),
    )
    for event in ("INSERT", "UPDATE")
)

_INCOMPATIBLE_SCHEMA_ERROR = (
    "既存のchat.sqliteは現行スキーマと互換性がありません。"
    "chat.sqliteを削除してdemo-apiを再起動してください。"
)


def _validate_existing_schema(conn: sqlite3.Connection) -> None:
    """バージョン分岐導入前のDBには、移行せず再生成を案内する。"""
    thread_columns = {row["name"] for row in conn.execute("PRAGMA table_info(threads)")}
    sequence_columns = {row["name"] for row in conn.execute("PRAGMA table_info(sequences)")}
    if not thread_columns and not sequence_columns:
        return

    if (
        "current_leaf_sequence_id" not in thread_columns
        or not {
            "parent_sequence_id",
            "active_child_sequence_id",
            "updated_at",
        }
        <= sequence_columns
    ):
        raise RuntimeError(_INCOMPATIBLE_SCHEMA_ERROR)

    legacy_thread = conn.execute(
        """
        SELECT 1
        FROM threads
        WHERE current_leaf_sequence_id IS NULL
          AND EXISTS (
              SELECT 1
              FROM sequences
              WHERE sequences.thread_id = threads.id
          )
        LIMIT 1
        """
    ).fetchone()
    if legacy_thread is not None:
        raise RuntimeError(_INCOMPATIBLE_SCHEMA_ERROR)


def init_chat_db(path: Path) -> sqlite3.Connection:
    """chat.sqliteを初期化して接続を返す。

    バージョン分岐導入前のDBは削除・再生成を案内する。
    """
    path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(path), check_same_thread=False)
    conn.row_factory = sqlite3.Row
    try:
        conn.execute("PRAGMA foreign_keys = ON")
        _validate_existing_schema(conn)
        conn.execute("PRAGMA journal_mode = WAL")
        conn.executescript(_CHAT_SCHEMA_DDL)
        conn.execute("INSERT OR IGNORE INTO user_settings (id, display_locale) VALUES (1, 'ja')")
        conn.commit()
    except Exception:
        conn.rollback()
        conn.close()
        raise
    return conn
