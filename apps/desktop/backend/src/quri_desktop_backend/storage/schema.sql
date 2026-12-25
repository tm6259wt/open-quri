-- 移行（migrations/）をすべて当てた後の DB の形。今の形を一か所で読むためのもので、アプリは読まない。
-- 移行を足したら、ここも同じ形に直す（tests/test_migrations.py が、移行を当てた DB と形を比べる）。

CREATE TABLE threads (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    external_id TEXT NOT NULL UNIQUE,
    title TEXT NOT NULL DEFAULT '',
    scope TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    -- 現在表示中の枝の末端 sequence（内部 id）。空スレッドだけが NULL。
    current_leaf_sequence_id INTEGER REFERENCES sequences(id)
);

CREATE TABLE sequences (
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

CREATE TABLE messages (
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

-- 回答配信後のメモリ更新を、会話と同じDB・トランザクションで追跡する。
CREATE TABLE memory_pending (
    thread_id TEXT PRIMARY KEY,
    revision INTEGER NOT NULL,
    delivered_sequence_id INTEGER,
    failures INTEGER NOT NULL DEFAULT 0
);

CREATE TRIGGER memory_thread_changed
AFTER UPDATE OF current_leaf_sequence_id, title ON threads
WHEN NEW.current_leaf_sequence_id IS NOT OLD.current_leaf_sequence_id
     OR NEW.title IS NOT OLD.title
BEGIN
    INSERT INTO memory_pending (thread_id, revision) VALUES (NEW.external_id, 1)
    ON CONFLICT(thread_id) DO UPDATE SET revision=revision+1, failures=0;
END;
