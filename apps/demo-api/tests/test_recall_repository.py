import sqlite3
from pathlib import Path

import pytest

from src.infrastructure.chat_db import init_chat_db


@pytest.mark.parametrize(("focus", "day"), [("文", "2027-01-02"), ("別", "2027-01-01")])
def test_同じ所も同じ日も二つは書き込めない(tmp_path: Path, focus: str, day: str) -> None:
    db = init_chat_db(tmp_path / "chat.sqlite")
    sql = """INSERT INTO recall_items(id,focus,title,created_at,counted_on,kept_on,writing)
           VALUES (?,?,'本','2027-01-01T05:00Z',?,'2027-01-01','waiting')"""
    db.execute(sql, ("1", "文", "2027-01-01"))
    with pytest.raises(sqlite3.IntegrityError, match="UNIQUE"):
        db.execute(sql, ("2", focus, day))
