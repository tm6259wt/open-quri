"""会話と同じ DB に、専用の接続で思い出したい所を保存する。"""

import asyncio
import sqlite3
from datetime import date, datetime
from threading import Lock
from uuid import UUID

from py_models import MessageFocus
from quri_chat_core.domain.value_objects.message_id import MessageId
from quri_chat_core.domain.value_objects.recall_question import RecallQuestion

from src.application.recall import (
    Add,
    Change,
    RecallItem,
    RecallItemNotFoundError,
    Scheduled,
    Transition,
    Unwritten,
    Writing,
    decide_keep,
)
from src.focus_contract import focus_from_contract, focus_to_contract


def _item(row: sqlite3.Row) -> RecallItem:
    if row["question"] is not None:
        state = Scheduled(
            RecallQuestion(row["question"], row["answer"], row["hint"]),
            date.fromisoformat(row["due_on"]),
            bool(row["seen"]),
            row["writing"],
        )
    elif row["writing"] == "waiting":
        state = Writing(UUID(row["back_to"]) if row["back_to"] else None)
    else:
        state = Unwritten(row["writing"], bool(row["seen"]))
    return RecallItem(
        state=state,
        ended=row["ended"],
        asked=row["asked"],
        talked_until=datetime.fromisoformat(row["talked_until"]) if row["talked_until"] else None,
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
                self._save(result)
                return result
            if result.replaces:
                self._conn.execute(
                    "UPDATE recall_items SET ended='replaced' WHERE id=?", (str(result.replaces),)
                )
            new = result.item
            # 契約のフィールド順にそろえ、同じ所の JSON が必ず一致するようにする。
            self._conn.execute(
                """
                INSERT INTO recall_items
                (id,focus,title,explanation_id,created_at,counted_on,kept_on,back_to,writing)
                VALUES (?,?,?,?,?,?,?,?,'waiting')
            """,
                (
                    str(new.id),
                    focus_to_contract(new.focus).model_dump_json(),
                    new.title,
                    str(new.explanation_id.value) if new.explanation_id else None,
                    new.created_at.isoformat(),
                    new.counted_on.isoformat(),
                    new.kept_on.isoformat(),
                    str(new.state.back_to)
                    if isinstance(new.state, Writing) and new.state.back_to
                    else None,
                ),
            )
            return result

    def _get(self, item_id: UUID) -> RecallItem:
        row = self._conn.execute(
            "SELECT * FROM recall_items WHERE id=?", (str(item_id),)
        ).fetchone()
        if row is None:
            raise RecallItemNotFoundError
        return _item(row)

    async def change(self, item_id: UUID, transition: Transition) -> tuple[RecallItem, ...]:
        return await asyncio.to_thread(self._change_sync, item_id, transition)

    def _change_sync(self, item_id: UUID, transition: Transition) -> tuple[RecallItem, ...]:
        with self._lock, self._conn:
            self._conn.execute("BEGIN IMMEDIATE")
            item = self._get(item_id)
            back = item.state.back_to if isinstance(item.state, Writing) else None
            changes = transition(Change(item, self._active(), self._get(back) if back else None))
            for changed in changes:
                self._save(changed)
            return changes

    def _save(self, item: RecallItem) -> None:
        state = item.state
        question = state.question if isinstance(state, Scheduled) else None
        if isinstance(state, Writing):
            writing = "waiting"
        elif isinstance(state, Unwritten):
            writing = state.reason
        else:
            writing = state.new_question
        self._conn.execute(
            """
            UPDATE recall_items SET explanation_id=?, kept_on=?, asked=?, ended=?, writing=?,
              seen=?, back_to=?, question=?, answer=?, hint=?, due_on=?, talked_until=? WHERE id=?
            """,
            (
                str(item.explanation_id.value) if item.explanation_id else None,
                item.kept_on.isoformat(),
                item.asked,
                item.ended,
                writing,
                False if isinstance(state, Writing) else state.seen,
                str(state.back_to) if isinstance(state, Writing) and state.back_to else None,
                question.question if question else None,
                question.answer if question else None,
                question.hint if question else None,
                state.due_on.isoformat() if isinstance(state, Scheduled) else None,
                item.talked_until.isoformat() if item.talked_until else None,
                str(item.id),
            ),
        )
