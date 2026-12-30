"""説明ごとに問いを一つ決めるときの、待つ人と作成の関係。"""

import asyncio
from uuid import uuid4

from quri_chat_core.domain.value_objects.focus_view import PageText, PassageView
from quri_chat_core.domain.value_objects.message_focus import MaterialPassage, MessageFocus
from quri_chat_core.domain.value_objects.message_id import MessageId
from quri_chat_core.domain.value_objects.thread_id import ThreadId

from src.application.focus_questions import Decision, Explanation, FocusQuestions

_PASSAGE = MaterialPassage(uuid4(), 1, "選んだ文")


class _Repository:
    """保存が始まったことを知らせ、許すまで終わらない保存先"""

    def __init__(self) -> None:
        self.saving, self.release = asyncio.Event(), asyncio.Event()
        self.saved: list[Decision] = []

    async def get_explanation(self, _message_id: MessageId) -> Explanation | Decision:
        if self.saved:
            return self.saved[0]
        return Explanation(ThreadId(uuid4()), _PASSAGE, "質問", "説明")

    async def save_decision(self, _message_id: MessageId, decision: Decision) -> None:
        self.saving.set()
        await self.release.wait()
        self.saved.append(decision)


class _Reader:
    async def read(self, focus: MessageFocus) -> PassageView:
        assert isinstance(focus, MaterialPassage)
        return PassageView(focus, "教材", (PageText(1, "本文"),))


class _Writer:
    def __init__(self) -> None:
        self.calls = 0

    async def write(self, **_kwargs: object) -> str | None:
        self.calls += 1
        return "何が起きますか？"


async def test_決めた後に全員が離れても保存と記録を終え_次の人は同じ物を待つ() -> None:
    repo, writer, recorded = _Repository(), _Writer(), []
    questions = FocusQuestions(repo, _Reader(), writer, lambda *args: recorded.append(args))
    message_id = MessageId(uuid4())

    async with asyncio.timeout(5):
        left = asyncio.create_task(questions.get_or_write(message_id))
        await repo.saving.wait()
        left.cancel()
        await asyncio.gather(left, return_exceptions=True)
        next_one = asyncio.create_task(questions.get_or_write(message_id))
        await asyncio.sleep(0)
        repo.release.set()
        assert await next_one == "何が起きますか？"

    assert repo.saved == [Decision("何が起きますか？")]
    assert len(recorded) == 1
    assert writer.calls == 1


async def test_作成を止めている間に来た要求は_止まる作成を待たずに新しく作る() -> None:
    repo, writer = _Repository(), _Writer()
    repo.release.set()
    started, stopping, stopped = asyncio.Event(), asyncio.Event(), asyncio.Event()
    finish = writer.write

    async def write_slowly_to_stop(**_kwargs: object) -> str | None:
        writer.write = finish  # type: ignore[method-assign]
        started.set()
        try:
            await asyncio.Event().wait()
        finally:
            stopping.set()
            await stopped.wait()
        return None

    writer.write = write_slowly_to_stop  # type: ignore[method-assign]
    questions = FocusQuestions(repo, _Reader(), writer)
    message_id = MessageId(uuid4())

    async with asyncio.timeout(5):
        left = asyncio.create_task(questions.get_or_write(message_id))
        await started.wait()
        left.cancel()
        await stopping.wait()
        reloaded = asyncio.create_task(questions.get_or_write(message_id))
        await asyncio.sleep(0)
        stopped.set()
        assert await reloaded == "何が起きますか？"
        await asyncio.gather(left, return_exceptions=True)
