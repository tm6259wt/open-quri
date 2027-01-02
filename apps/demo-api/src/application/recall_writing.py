"""説明を待つ人がいない間だけ、先に残した所から一つずつ問いを作る。"""

import asyncio
import logging
import time
from collections.abc import Callable
from datetime import datetime
from typing import Protocol

from quri_chat_core.application.recall_question_writer import RecallQuestionWriter
from quri_chat_core.domain.value_objects.message_focus import MessageFocus
from quri_chat_core.domain.value_objects.message_id import MessageId
from quri_chat_core.domain.value_objects.recall_question import RecallTalk

from src.application.answering import Answering
from src.application.focus_reader import FocusReader
from src.application.recall import Add, RecallItem, RecallRepository, Writing

logger = logging.getLogger(__name__)

# 説明の直後にブラウザから続きの問いが届く。読み始めた画像は中断してもモデルが読み終えてしまう。
_QUIET_SECONDS = 3


class Conversation(Protocol):
    async def get_recall_talks(
        self, focus: MessageFocus, explanation_id: MessageId | None
    ) -> tuple[list[RecallTalk], datetime | None]: ...

    async def get_display_locale(self) -> str: ...


class RecallWriting:
    def __init__(
        self,
        repo: RecallRepository,
        conversation: Conversation,
        reader: FocusReader,
        writer: RecallQuestionWriter,
        answering: Answering,
        record: Callable[[RecallItem, int, str, float], None] | None = None,
    ):
        self._record = record
        self._repo = repo
        self._conversation = conversation
        self._reader = reader
        self._writer = writer
        self._answering = answering
        self._changed = asyncio.Event()
        self._current: tuple[RecallItem, asyncio.Task[None]] | None = None

    def notify(self, change: Add | RecallItem) -> None:
        """同じ所を押し直しても、同じ頼みなら作成を続ける。"""
        if self._current:
            current, writing = self._current
            if isinstance(change, Add):
                obsolete = current.id == change.replaces
            else:
                obsolete = current.id == change.id and (
                    change.ended is not None or current.asked != change.asked
                )
            if obsolete:
                writing.cancel()
        self._changed.set()

    async def run(self) -> None:
        while True:
            try:
                started = await self._answering.wait_until_quiet(_QUIET_SECONDS)
                self._changed.clear()
                items = await self._repo.active()
                item = next((i for i in reversed(items) if isinstance(i.state, Writing)), None)
                if item is None:
                    await self._changed.wait()
                elif not started.done() and not self._changed.is_set():
                    await self._until_interrupted(item, started)
            except Exception as exc:
                # DB 自体が使えないときもサーバーを止めず、復旧後に待っていた所から続ける。
                logger.warning("思い出す問いを保存できませんでした: %s", type(exc).__name__)
                await asyncio.sleep(_QUIET_SECONDS)

    async def _until_interrupted(self, item: RecallItem, started: asyncio.Future[None]) -> None:
        writing = asyncio.create_task(self._write(item, started))
        self._current = (item, writing)
        try:
            await asyncio.wait((writing, started), return_when=asyncio.FIRST_COMPLETED)
        finally:
            self._current = None
            writing.cancel()
            await asyncio.gather(writing, return_exceptions=True)
        if not writing.cancelled():
            writing.result()

    async def _write(self, item: RecallItem, started: asyncio.Future[None]) -> None:
        start = time.monotonic()
        talks: list[RecallTalk] = []
        until = None
        try:
            view = await self._reader.read(item.focus)
            talks, until = await self._conversation.get_recall_talks(
                item.focus, item.explanation_id
            )
            language = await self._conversation.get_display_locale()
            if started.done():
                return
            question = await self._writer.write(
                view=view, title=item.title, talks=talks, language=language
            )
            result = question or "nothing_to_ask"
        except Exception as exc:
            logger.warning("思い出す問いを作れませんでした: %s", type(exc).__name__)
            result = "failed"
        if started.done():
            return
        changes = await self._repo.change(
            item.id, lambda change: change.finish(item.asked, result, until)
        )
        if self._record and changes:
            outcome = result if isinstance(result, str) else "scheduled"
            self._record(item, len(talks), outcome, time.monotonic() - start)
