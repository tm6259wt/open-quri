"""SqliteThreadRepository の単体テスト"""

import asyncio
import sqlite3
from datetime import UTC, datetime
from pathlib import Path
from uuid import UUID, uuid4

import pytest
from quri_chat_core.domain.entities.message import Message
from quri_chat_core.domain.errors import MessageNotFoundError, ThreadNotFoundError
from quri_chat_core.domain.trace.trace import Trace
from quri_chat_core.domain.trace.trace_id import TraceId
from quri_chat_core.domain.trace.trace_step import ThoughtStep, ToolCallStep
from quri_chat_core.domain.trace.trace_step_id import TraceStepId
from quri_chat_core.domain.value_objects.message_feedback_type import MessageFeedbackType
from quri_chat_core.domain.value_objects.message_id import MessageId
from quri_chat_core.domain.value_objects.message_role import MessageRole
from quri_chat_core.domain.value_objects.scope import CourseScope, LectureScope
from quri_chat_core.domain.value_objects.thread_id import ThreadId
from quri_chat_core.domain.value_objects.user_id import UserId

from quri_desktop_backend.chat.sqlite_thread_repository import SqliteThreadRepository
from quri_desktop_backend.storage.database import open_database

USER = UserId(value="local-user")


@pytest.fixture
def chat_db(tmp_path: Path) -> sqlite3.Connection:
    return open_database(tmp_path / "db.sqlite")


@pytest.fixture
def repo(chat_db: sqlite3.Connection) -> SqliteThreadRepository:
    return SqliteThreadRepository(chat_db)


def _make_message(
    role: MessageRole = MessageRole.USER,
    content: str = "こんにちは",
) -> Message:
    return Message(
        id=MessageId(value=uuid4()),
        role=role,
        content=content,
        sent_at=datetime.now(UTC),
    )


def _make_assistant_message(content: str = "応答です") -> Message:
    return _make_message(role=MessageRole.ASSISTANT, content=content)


class TestCreateThread:
    async def test_スレッドを作成できる(self, repo: SqliteThreadRepository) -> None:
        thread = await repo.create_thread(USER, "テストスレッド")
        assert thread.title == "テストスレッド"
        assert thread.scope is None
        assert thread.sequences == ()

    async def test_スコープ付きでスレッドを作成できる(self, repo: SqliteThreadRepository) -> None:
        scope = CourseScope(course_slug="ml-basics")
        thread = await repo.create_thread(USER, "スコープ付き", scope=scope)
        assert thread.scope == scope

    async def test_作成したスレッドはexternal_idで取得できる(
        self, repo: SqliteThreadRepository
    ) -> None:
        thread = await repo.create_thread(USER, "取得テスト")
        found = await repo.get_thread_by_external_id(thread.id, USER)
        assert found is not None
        assert found.id == thread.id
        assert found.title == "取得テスト"


class TestGetThreadByExternalId:
    async def test_存在しないIDはNoneを返す(self, repo: SqliteThreadRepository) -> None:
        result = await repo.get_thread_by_external_id(ThreadId(value=uuid4()), USER)
        assert result is None

    async def test_シーケンスとメッセージが正しく復元される(
        self, repo: SqliteThreadRepository
    ) -> None:
        thread = await repo.create_thread(USER, "復元テスト")
        user_msg = _make_message(content="質問")
        asst_msg = _make_assistant_message(content="回答")
        await repo.add_sequence_with_messages(thread.id, (user_msg, asst_msg))

        found = await repo.get_thread_by_external_id(thread.id, USER)
        assert found is not None
        assert len(found.sequences) == 1
        assert len(found.sequences[0].messages) == 2


class TestListThreadsByUser:
    async def test_スレッド一覧を更新降順で返す(self, repo: SqliteThreadRepository) -> None:
        await repo.create_thread(USER, "スレッド1")
        await repo.create_thread(USER, "スレッド2")
        summaries = await repo.list_threads_by_user(USER)
        assert len(summaries) == 2
        titles = [s.title for s in summaries]
        assert "スレッド1" in titles
        assert "スレッド2" in titles

    async def test_スレッドが0件のときは空タプルを返す(self, repo: SqliteThreadRepository) -> None:
        summaries = await repo.list_threads_by_user(USER)
        assert summaries == ()

    async def test_limitを指定すると先頭N件のみ更新降順で返す(
        self, repo: SqliteThreadRepository
    ) -> None:
        await repo.create_thread(USER, "スレッド1")
        await repo.create_thread(USER, "スレッド2")
        await repo.create_thread(USER, "スレッド3")

        full = await repo.list_threads_by_user(USER)
        limited = await repo.list_threads_by_user(USER, limit=2)

        assert len(limited) == 2
        assert limited == full[:2]

    async def test_limit未指定のときは全件返す(self, repo: SqliteThreadRepository) -> None:
        await repo.create_thread(USER, "スレッド1")
        await repo.create_thread(USER, "スレッド2")

        summaries = await repo.list_threads_by_user(USER, limit=None)
        assert len(summaries) == 2


class TestAddSequenceWithMessages:
    async def test_メッセージが正しく保存される(self, repo: SqliteThreadRepository) -> None:
        thread = await repo.create_thread(USER, "保存テスト")
        user_msg = _make_message(content="ユーザーメッセージ")
        asst_msg = _make_assistant_message(content="アシスタントメッセージ")

        seq = await repo.add_sequence_with_messages(thread.id, (user_msg, asst_msg))
        assert len(seq.messages) == 2
        assert seq.messages[0].content == "ユーザーメッセージ"
        assert seq.messages[1].content == "アシスタントメッセージ"

    async def test_UUID_int_0はDB側で採番される(self, repo: SqliteThreadRepository) -> None:
        thread = await repo.create_thread(USER, "採番テスト")
        msg = Message(
            id=MessageId(value=UUID(int=0)),
            role=MessageRole.USER,
            content="採番確認",
            sent_at=datetime.now(UTC),
        )
        seq = await repo.add_sequence_with_messages(thread.id, (msg,))
        assert seq.messages[0].id.value != UUID(int=0)

    async def test_トレース付きシーケンスが保存できる(self, repo: SqliteThreadRepository) -> None:
        thread = await repo.create_thread(USER, "トレーステスト")
        user_msg = _make_message(content="トレース質問")
        asst_msg = _make_assistant_message(content="トレース回答")
        trace = Trace(
            id=TraceId(value=uuid4()),
            steps=(
                ThoughtStep(id=TraceStepId(value=uuid4()), content="考え中"),
                ToolCallStep(
                    id=TraceStepId(value=uuid4()),
                    tool_call_id="tc-1",
                    tool_name="keyword_search",
                    input={"query": "NN"},
                    output={"results": ["block1"]},
                ),
            ),
        )
        seq = await repo.add_sequence_with_messages(thread.id, (user_msg, asst_msg), trace=trace)
        assert seq.trace is not None

        found = await repo.get_thread_by_external_id(thread.id, USER)
        assert found is not None
        assert found.sequences[0].trace is not None
        steps = found.sequences[0].trace.steps
        assert len(steps) == 2
        assert isinstance(steps[0], ThoughtStep)
        assert isinstance(steps[1], ToolCallStep)

    async def test_存在しないスレッドにシーケンス追加するとThreadNotFoundError(
        self, repo: SqliteThreadRepository
    ) -> None:
        missing = ThreadId(value=uuid4())
        messages = (_make_message(),)

        with pytest.raises(ThreadNotFoundError):
            await repo.add_sequence_with_messages(missing, messages)


class TestUpdateThreadScope:
    async def test_スコープを変更できる(self, repo: SqliteThreadRepository) -> None:
        thread = await repo.create_thread(USER, "スコープ変更テスト")
        new_scope = LectureScope(course_slug="ml-basics", lecture_slug="nn")
        await repo.update_thread_scope(thread.id, USER, new_scope)

        found = await repo.get_thread_by_external_id(thread.id, USER)
        assert found is not None
        assert found.scope == new_scope

    async def test_スコープをNoneにできる(self, repo: SqliteThreadRepository) -> None:
        scope = CourseScope(course_slug="ml-basics")
        thread = await repo.create_thread(USER, "スコープ削除テスト", scope=scope)
        await repo.update_thread_scope(thread.id, USER, None)

        found = await repo.get_thread_by_external_id(thread.id, USER)
        assert found is not None
        assert found.scope is None

    async def test_存在しないスレッドの変更はThreadNotFoundError(
        self, repo: SqliteThreadRepository
    ) -> None:
        with pytest.raises(ThreadNotFoundError):
            await repo.update_thread_scope(ThreadId(value=uuid4()), USER, None)


class TestUpdateThread:
    async def test_スコープとタイトルを一度の更新で変更できる(
        self, repo: SqliteThreadRepository
    ) -> None:
        thread = await repo.create_thread(USER, "変更前")
        scope = CourseScope(course_slug="ml-basics")

        await repo.update_thread(
            thread.id,
            USER,
            scope=scope,
            update_scope=True,
            title="変更後",
        )

        found = await repo.get_thread_by_external_id(thread.id, USER)
        assert found is not None
        assert found.scope == scope
        assert found.title == "変更後"

    async def test_存在しないスレッドの変更はThreadNotFoundError(
        self, repo: SqliteThreadRepository
    ) -> None:
        with pytest.raises(ThreadNotFoundError):
            await repo.update_thread(ThreadId(value=uuid4()), USER, title="変更後")

    async def test_同じ接続への並行更新がすべて成功する(self, repo: SqliteThreadRepository) -> None:
        thread = await repo.create_thread(USER, "変更前")
        scope = CourseScope(course_slug="ml-basics")

        results = await asyncio.gather(
            *(
                repo.update_thread(
                    thread.id,
                    USER,
                    scope=scope if index % 2 else None,
                    update_scope=index % 2 == 1,
                    title=f"変更後{index}" if index % 2 == 0 else None,
                )
                for index in range(400)
            ),
            return_exceptions=True,
        )

        assert [result for result in results if isinstance(result, Exception)] == []


class TestGetMessageOwnedBy:
    async def test_存在するメッセージを取得できる(self, repo: SqliteThreadRepository) -> None:
        thread = await repo.create_thread(USER, "メッセージ取得テスト")
        asst_msg = _make_assistant_message()
        seq = await repo.add_sequence_with_messages(thread.id, (_make_message(), asst_msg))
        asst_id = seq.messages[1].id

        found = await repo.get_message_owned_by(asst_id, USER)
        assert found is not None
        assert found.id == asst_id
        assert found.role == MessageRole.ASSISTANT

    async def test_存在しないメッセージはNoneを返す(self, repo: SqliteThreadRepository) -> None:
        result = await repo.get_message_owned_by(MessageId(value=uuid4()), USER)
        assert result is None


class TestSaveMessage:
    async def test_フィードバックを保存できる(self, repo: SqliteThreadRepository) -> None:
        thread = await repo.create_thread(USER, "フィードバックテスト")
        asst_msg = _make_assistant_message()
        seq = await repo.add_sequence_with_messages(thread.id, (_make_message(), asst_msg))
        asst_id = seq.messages[1].id

        found = await repo.get_message_owned_by(asst_id, USER)
        assert found is not None
        updated = found.with_feedback(MessageFeedbackType.GOOD)
        await repo.save_message(updated, USER)

        refetched = await repo.get_message_owned_by(asst_id, USER)
        assert refetched is not None
        assert refetched.feedback == MessageFeedbackType.GOOD

    async def test_存在しないメッセージの保存はMessageNotFoundError(
        self, repo: SqliteThreadRepository
    ) -> None:
        phantom = Message(
            id=MessageId(value=uuid4()),
            role=MessageRole.ASSISTANT,
            content="幽霊",
            sent_at=datetime.now(UTC),
        )
        with pytest.raises(MessageNotFoundError):
            await repo.save_message(phantom, USER)
