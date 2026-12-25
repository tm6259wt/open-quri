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
