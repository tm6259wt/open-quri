"""質問だけで作った sequence に、ツールの記録と回答を足して保存するテスト"""

from collections.abc import Iterator
from contextlib import closing
from datetime import UTC, datetime
from pathlib import Path
from uuid import uuid4

import pytest
from quri_chat_core.domain.entities.message import Message
from quri_chat_core.domain.entities.sequence import Sequence
from quri_chat_core.domain.entities.thread import Thread
from quri_chat_core.domain.errors import ThreadNotFoundError
from quri_chat_core.domain.trace.trace import Trace
from quri_chat_core.domain.trace.trace_id import TraceId
from quri_chat_core.domain.trace.trace_step import ThoughtStep
from quri_chat_core.domain.trace.trace_step_id import TraceStepId
from quri_chat_core.domain.value_objects.message_feedback_type import MessageFeedbackType
from quri_chat_core.domain.value_objects.message_id import MessageId
from quri_chat_core.domain.value_objects.message_role import MessageRole
from quri_chat_core.domain.value_objects.parent_ref import RootParent
from quri_chat_core.domain.value_objects.user_id import UserId

from quri_desktop_backend.chat.sqlite_thread_repository import SqliteThreadRepository
from quri_desktop_backend.storage.database import open_database

USER = UserId(value="local-user")


@pytest.fixture
def repo(tmp_path: Path) -> Iterator[SqliteThreadRepository]:
    with closing(open_database(tmp_path / "db.sqlite")) as conn:
        yield SqliteThreadRepository(conn)


def _message(role: MessageRole, content: str) -> Message:
    return Message(
        id=MessageId(value=uuid4()), role=role, content=content, sent_at=datetime.now(UTC)
    )


def _question() -> Message:
    return _message(MessageRole.USER, "質問")


def _answer() -> Message:
    return _message(MessageRole.ASSISTANT, "回答")


def _trace(content: str) -> Trace:
    step = ThoughtStep(id=TraceStepId(value=uuid4()), content=content)
    return Trace(id=TraceId(value=uuid4()), steps=(step,))


async def _open(repo: SqliteThreadRepository, thread: Thread) -> Thread:
    opened = await repo.get_thread_by_external_id(thread.id, USER)
    assert opened is not None
    return opened


def _steps(sequence: Sequence) -> tuple:
    return sequence.trace.steps if sequence.trace is not None else ()


async def test_答え終える前に保存し直すと新しい記録に置き換わる(
    repo: SqliteThreadRepository,
) -> None:
    thread = await repo.create_thread(USER, "記録")
    asked = await repo.add_sequence_with_messages(thread.id, (_question(),))
    latest = asked.with_trace(_trace("2つ目"))

    await repo.save_sequence(thread.id, asked.with_trace(_trace("1つ目")))
    await repo.save_sequence(thread.id, latest)

    [saved] = (await _open(repo, thread)).sequences
    assert saved.messages == asked.messages
    assert _steps(saved) == _steps(latest)


async def test_完了した_sequence_を保存すると回答と記録が残る(repo: SqliteThreadRepository) -> None:
    thread = await repo.create_thread(USER, "回答")
    asked = await repo.add_sequence_with_messages(thread.id, (_question(),))
    completed = asked.with_trace(_trace("考え")).complete(_answer())

    await repo.save_sequence(thread.id, completed)

    [saved] = (await _open(repo, thread)).sequences
    assert (saved.id, saved.messages) == (completed.id, completed.messages)
    assert _steps(saved) == _steps(completed)


async def test_保存し直しても付いた評価を上書きしない(repo: SqliteThreadRepository) -> None:
    thread = await repo.create_thread(USER, "評価")
    asked = await repo.add_sequence_with_messages(thread.id, (_question(),))
    answer = _answer()
    completed = asked.complete(answer)
    await repo.save_sequence(thread.id, completed)
    rated = answer.with_feedback(MessageFeedbackType.GOOD)
    await repo.save_message(rated, USER)

    await repo.save_sequence(thread.id, completed)

    [saved] = (await _open(repo, thread)).sequences
    assert saved.messages == (*asked.messages, rated)


async def test_答えている間に切り替えた枝を戻さない(repo: SqliteThreadRepository) -> None:
    thread = await repo.create_thread(USER, "枝")
    original = await repo.add_sequence_with_messages(thread.id, (_question(), _answer()))
    edited = await repo.add_sequence_with_messages(thread.id, (_question(),), parent=RootParent())
    await repo.set_active_sequence(thread.id, original.id, USER)

    await repo.save_sequence(thread.id, edited.complete(_answer()))

    assert (await _open(repo, thread)).current_leaf_sequence_id == original.id


async def test_別スレッドの_sequence_としては保存できない(repo: SqliteThreadRepository) -> None:
    thread = await repo.create_thread(USER, "a")
    other = await repo.create_thread(USER, "b")
    asked = await repo.add_sequence_with_messages(thread.id, (_question(),))
    completed = asked.with_trace(_trace("別")).complete(_answer())

    with pytest.raises(ThreadNotFoundError):
        await repo.save_sequence(other.id, completed)

    [saved] = (await _open(repo, thread)).sequences
    assert (saved.messages, saved.trace) == (asked.messages, None)
