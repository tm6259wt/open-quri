"""会話と同じ DB に、専用の接続で思い出したい所を保存する。"""

import asyncio
import sqlite3
from datetime import date, datetime
from threading import Lock
from uuid import UUID

from py_models import MessageFocus
from quri_chat_core.domain.value_objects.message_id import MessageId

from src.application.recall import Add, RecallItem, RecallItemNotFoundError, decide_keep
from src.focus_contract import focus_from_contract, focus_to_contract


def _item(row: sqlite3.Row) -> RecallItem:
    return RecallItem(
        id=UUID(row["id"]),
        focus=focus_from_contract(MessageFocus.model_validate_json(row["focus"])),
        title=row["title"],
        explanation_id=MessageId(UUID(row["explanation_id"])) if row["explanation_id"] else None,
        created_at=datetime.fromisoformat(row["created_at"]),
        counted_on=date.fromisoformat(row["counted_on"]),
        kept_on=date.fromisoformat(row["kept_on"]),
    )


class SqliteRecallRepository:
    def __init__(self, conn: sqlite3.Connection):
        self._conn = conn
        self._lock = Lock()

    def _active(self) -> list[RecallItem]:
        return [
            _item(row)
            for row in self._conn.execute(
                "SELECT * FROM recall_items WHERE ended IS NULL ORDER BY created_at DESC, rowid DESC"
            )
        ]

    async def active(self) -> list[RecallItem]:
        return await asyncio.to_thread(self._active_sync)

    def _active_sync(self) -> list[RecallItem]:
        with self._lock:
            return self._active()

    async def keep(self, new: RecallItem, replaces: UUID | None) -> Add | RecallItem:
        return await asyncio.to_thread(self._keep_sync, new, replaces)

    def _keep_sync(self, new: RecallItem, replaces: UUID | None) -> Add | RecallItem:
        with self._lock, self._conn:
            self._conn.execute("BEGIN IMMEDIATE")
            result = decide_keep(self._active(), new, replaces)
            if isinstance(result, RecallItem):
                return result
            if result.replaces:
                self._conn.execute(
                    "UPDATE recall_items SET ended='replaced' WHERE id=?", (str(result.replaces),)
                )
            # 契約のフィールド順にそろえ、同じ所の JSON が必ず一致するようにする。
            self._conn.execute(
                """
                INSERT INTO recall_items
                (id,focus,title,explanation_id,created_at,counted_on,kept_on,writing)
                VALUES (?,?,?,?,?,?,?,'waiting')
            """,
                (
                    str(new.id),
                    focus_to_contract(new.focus).model_dump_json(),
                    new.title,
                    str(new.explanation_id.value) if new.explanation_id else None,
                    new.created_at.isoformat(),
                    new.counted_on.isoformat(),
                    new.kept_on.isoformat(),
                ),
            )
            return result

    async def remove(self, item_id: UUID) -> None:
        await asyncio.to_thread(self._remove_sync, item_id)

    def _remove_sync(self, item_id: UUID) -> None:
        with self._lock, self._conn:
            cursor = self._conn.execute(
                "UPDATE recall_items SET ended=coalesce(ended,'removed') WHERE id=?",
                (str(item_id),),
            )
            if not cursor.rowcount:
                raise RecallItemNotFoundError
