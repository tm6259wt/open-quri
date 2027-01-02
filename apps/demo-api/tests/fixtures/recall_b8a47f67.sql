CREATE TABLE IF NOT EXISTS recall_items (
    -- 選んだ所と講義の題。説明から残したときだけ、その回答の ID も持つ。
    id TEXT PRIMARY KEY,
    focus TEXT NOT NULL,
    title TEXT NOT NULL,
    explanation_id TEXT,
    created_at TEXT NOT NULL,
    -- 勧めから残すと、聞いた日として数え、押した日から出題までの日数を数える。
    counted_on TEXT NOT NULL,
    kept_on TEXT NOT NULL,
    -- 問いができるまでは作成の状態だけを持つ。
    question TEXT,
    answer TEXT,
    hint TEXT,
    due_on TEXT,
    writing TEXT CHECK (writing IN ('waiting', 'failed', 'nothing_to_ask')),
    -- 古い返事を採用しないための依頼番号と、問いに使った会話の末尾。
    asked INTEGER NOT NULL DEFAULT 1,
    talked_until TEXT,
    -- 見た印、「まだ」の回数、一覧から外れた理由。
    seen INTEGER NOT NULL DEFAULT 0,
    not_yet INTEGER NOT NULL DEFAULT 0,
    ended TEXT CHECK (ended IN ('finished', 'removed', 'replaced')),
    -- 新しい問いが作れなかったときに戻す、入れ替え前の記録。
    back_to TEXT REFERENCES recall_items(id),
    CHECK ((question IS NULL) = (answer IS NULL)),
    CHECK (hint IS NULL OR question IS NOT NULL),
    CHECK (due_on IS NULL OR question IS NOT NULL),
    CHECK (question IS NOT NULL OR writing IS NOT NULL)
);
CREATE UNIQUE INDEX IF NOT EXISTS recall_items_place_idx ON recall_items(focus) WHERE ended IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS recall_items_day_idx ON recall_items(counted_on) WHERE ended IS NULL;
