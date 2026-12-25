"""会話の保存が読み書きするすべての列が移行にもあることを、書いて読み戻して確かめるテスト"""

from collections.abc import Iterator
from contextlib import closing
from datetime import UTC, datetime
from pathlib import Path
from uuid import uuid4

import pytest
from quri_chat_core.domain.entities.message import Message
from quri_chat_core.domain.trace.trace import Trace
from quri_chat_core.domain.trace.trace_id import TraceId
from quri_chat_core.domain.trace.trace_step import ThoughtStep
from quri_chat_core.domain.trace.trace_step_id import TraceStepId
from quri_chat_core.domain.value_objects.context_reference import MaterialReference
from quri_chat_core.domain.value_objects.message_feedback_type import MessageFeedbackType
from quri_chat_core.domain.value_objects.message_id import MessageId
from quri_chat_core.domain.value_objects.message_role import MessageRole
from quri_chat_core.domain.value_objects.scope import CourseScope
from quri_chat_core.domain.value_objects.source_document import SourceDocument
from quri_chat_core.domain.value_objects.user_id import UserId

from quri_desktop_backend.chat.sqlite_thread_repository import SqliteThreadRepository
from quri_desktop_backend.storage.database import open_database

USER = UserId(value="local-user")
SCOPE = CourseScope(course_slug="ml-basics")


@pytest.fixture
def repo(tmp_path: Path) -> Iterator[SqliteThreadRepository]:
    with closing(open_database(tmp_path / "db.sqlite")) as conn:
        yield SqliteThreadRepository(conn)


def _message(role: MessageRole, content: str) -> Message:
    return Message(
        id=MessageId(value=uuid4()), role=role, content=content, sent_at=datetime.now(UTC)
    )


async def test_conversation_round_trips_through_migrated_db(repo: SqliteThreadRepository) -> None:
    """題名・範囲・引用・参照・思考の過程・評価を付けた会話を、書いたとおりに読み戻せる"""
    material_id = uuid4()
    question = Message(
        id=MessageId(value=uuid4()),
        role=MessageRole.USER,
        content="質問",
        sent_at=datetime.now(UTC),
        references=(MaterialReference(material_id=material_id),),
    )
    answer = Message(
        id=MessageId(value=uuid4()),
        role=MessageRole.ASSISTANT,
        content="回答",
        sent_at=datetime.now(UTC),
        citations=(
            SourceDocument(
                source_type="lecture",
                media_type="application/pdf",
                title="第1回",
                excerpt="抜粋",
                material_id=material_id,
                page_number=3,
            ),
        ),
    )
    trace = Trace(
        id=TraceId(value=uuid4()),
        steps=(ThoughtStep(id=TraceStepId(value=uuid4()), content="考え中"),),
    )
    created = await repo.create_thread(USER, "変更前")

    await repo.add_sequence_with_messages(created.id, (question, answer), trace=trace)
    await repo.update_thread(created.id, USER, scope=SCOPE, update_scope=True, title="変更後")
    rated = answer.with_feedback(MessageFeedbackType.GOOD)
    await repo.save_message(rated, USER)

    thread = await repo.get_thread_by_external_id(created.id, USER)
    assert thread is not None
    assert (thread.title, thread.scope) == ("変更後", SCOPE)
    assert [sequence.messages for sequence in thread.sequences] == [(question, rated)]
    restored_trace = thread.sequences[0].trace
    assert restored_trace is not None
    assert restored_trace.steps == trace.steps
    found = await repo.get_message_owned_by(answer.id, USER)
    assert found is not None
    assert (found.id, found.feedback) == (answer.id, MessageFeedbackType.GOOD)
    summaries = await repo.list_threads_by_user(USER)
    assert [(summary.title, summary.message_count) for summary in summaries] == [("変更後", 2)]
