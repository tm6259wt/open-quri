"""選んだ文の説明ごとに、教材の例で考える問いを一つ決める。"""

import asyncio
from collections.abc import Callable
from dataclasses import dataclass
from typing import Protocol

from quri_chat_core.application.passage_question_writer import PassageQuestionWriter
from quri_chat_core.domain.value_objects.message_focus import MaterialPassage
from quri_chat_core.domain.value_objects.message_id import MessageId
from quri_chat_core.domain.value_objects.thread_id import ThreadId

from src.application.passages import PassageReader


class QuestionGenerationError(Exception):
    """モデルから問いの作成結果を得られなかった。"""


class NotPassageExplanationError(Exception):
    """選んだ文への説明ではない。"""


@dataclass(frozen=True)
class Explanation:
    thread_id: ThreadId
    passage: MaterialPassage
    question: str
    explanation: str


@dataclass(frozen=True)
class Decision:
    text: str | None


class PassageQuestionRepository(Protocol):
    async def get_explanation(self, message_id: MessageId) -> Explanation | Decision: ...

    async def save_decision(self, message_id: MessageId, decision: Decision) -> None: ...


@dataclass
class _Pending:
    task: asyncio.Task[str | None]
    waiters: int = 0


class PassageQuestions:
    def __init__(
        self,
        repo: PassageQuestionRepository,
        reader: PassageReader,
        writer: PassageQuestionWriter,
        record: Callable[[MessageId, Explanation, Decision], None] | None = None,
    ):
        self._record = record
        self._repo = repo
        self._reader = reader
        self._writer = writer
        self._pending: dict[MessageId, _Pending] = {}

    async def get_or_write(self, message_id: MessageId) -> str | None:
        pending = self._pending.get(message_id)
        if pending is None:
            pending = _Pending(asyncio.create_task(self._decide(message_id)))
            self._pending[message_id] = pending
        pending.waiters += 1
        try:
            # 一人の切断で、同じ説明を待つほかの人の作成まで止めない。
            return await asyncio.shield(pending.task)
        finally:
            pending.waiters -= 1
            if not pending.waiters:
                del self._pending[message_id]
                if not pending.task.done():
                    pending.task.cancel()
                    await asyncio.gather(pending.task, return_exceptions=True)

    async def _decide(self, message_id: MessageId) -> str | None:
        source = await self._repo.get_explanation(message_id)
        if isinstance(source, Decision):
            return source.text
        view = await self._reader.read(source.passage)
        try:
            text = await self._writer.write(
                view=view, question=source.question, explanation=source.explanation
            )
        except Exception as exc:
            raise QuestionGenerationError from exc
        decision = Decision(text)
        await self._repo.save_decision(message_id, decision)
        if self._record:
            self._record(message_id, source, decision)
        return text
