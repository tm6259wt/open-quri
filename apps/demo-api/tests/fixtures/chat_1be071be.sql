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

CREATE TABLE IF NOT EXISTS message_page_focus (
    message_id INTEGER PRIMARY KEY REFERENCES messages(id),
    material_id TEXT NOT NULL,
    page_number INTEGER NOT NULL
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
