"""文、選んだ所、ページ全体の説明ごとに、教材の例で考える問いを一つ決める。"""

import asyncio
from collections.abc import Callable
from contextlib import nullcontext
from dataclasses import dataclass
from typing import Protocol

from quri_chat_core.application.focus_question_writer import FocusQuestionWriter
from quri_chat_core.domain.value_objects.message_focus import MessageFocus
from quri_chat_core.domain.value_objects.message_id import MessageId
from quri_chat_core.domain.value_objects.thread_id import ThreadId

from src.application.answering import Answering
from src.application.focus_reader import FocusReader


class QuestionGenerationError(Exception):
    """モデルから問いの作成結果を得られなかった。"""


class NotFocusExplanationError(Exception):
    """文、選んだ所、ページ全体への説明ではない。"""


@dataclass(frozen=True)
class Explanation:
    thread_id: ThreadId
    focus: MessageFocus
    question: str
    explanation: str


@dataclass(frozen=True)
class Decision:
    text: str | None


class FocusQuestionRepository(Protocol):
    async def get_explanation(self, message_id: MessageId) -> Explanation | Decision: ...

    async def save_decision(self, message_id: MessageId, decision: Decision) -> None: ...


@dataclass
class _Pending:
    """作っている途中の問い。同じ説明への要求は、同じ作成の結果を待つ。"""

    waiters: int = 0
    # モデルが作り終えたら False
    writing: bool = True


class FocusQuestions:
    """説明ごとに問いを一つ決めて覚えておく。決めた後は、モデルを呼ばずに同じ結果を返す。"""

    def __init__(
        self,
        repo: FocusQuestionRepository,
        reader: FocusReader,
        writer: FocusQuestionWriter,
        record: Callable[[MessageId, Explanation, Decision], None] | None = None,
        answering: Answering | None = None,
    ):
        self._answering = answering
        self._record = record
        self._repo = repo
        self._reader = reader
        self._writer = writer
        self._pending: dict[MessageId, tuple[_Pending, asyncio.Task[str | None]]] = {}

    async def get_or_write(self, message_id: MessageId) -> str | None:
        """
        Returns:
            問い。出さないと決めたら None

        Raises:
            MessageNotFoundError: メッセージがない場合
            NotFocusExplanationError: 文、選んだ所、ページ全体への説明ではない場合
            FocusNotFoundError: 教材のページを読めない場合
            QuestionGenerationError: モデルから結果を得られなかった場合
        """
        if message_id not in self._pending:
            created = _Pending()
            deciding = asyncio.create_task(self._decide(message_id, created))
            deciding.add_done_callback(lambda _: self._forget(message_id, created))
            self._pending[message_id] = (created, deciding)
        pending, task = self._pending[message_id]
        pending.waiters += 1
        try:
            # 一人の切断で、同じ説明を待つほかの人の作成まで止めない
            return await asyncio.shield(task)
        finally:
            pending.waiters -= 1
            # 待つ人がいなければ、モデルを次の質問に空ける。作り終えた後は、保存まで終えさせる
            if not pending.waiters and pending.writing and not task.done():
                # 止めている間に来た要求が、止まる作成を待たないように、先に外す
                self._forget(message_id, pending)
                task.cancel()
                await asyncio.gather(task, return_exceptions=True)

    def _forget(self, message_id: MessageId, pending: _Pending) -> None:
        if message_id in self._pending and self._pending[message_id][0] is pending:
            del self._pending[message_id]

    async def _decide(self, message_id: MessageId, pending: _Pending) -> str | None:
        source = await self._repo.get_explanation(message_id)
        if isinstance(source, Decision):
            return source.text
        with self._answering.hold() if self._answering else nullcontext():
            view = await self._reader.read(source.focus)
            try:
                text = await self._writer.write(
                    view=view, question=source.question, explanation=source.explanation
                )
            except Exception as exc:
                raise QuestionGenerationError from exc
        pending.writing = False
        decision = Decision(text)
        await self._repo.save_decision(message_id, decision)
        if self._record:
            self._record(message_id, source, decision)
        return text
