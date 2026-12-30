"""SqliteThreadRepositoryのメッセージ編集バージョン分岐の単体テスト。

ツリー構築、アクティブパスと兄弟metadata、祖先パス、バージョン切替、
所有権検証を検証する。
"""

import sqlite3
from contextlib import closing
from dataclasses import replace
from datetime import UTC, datetime, timedelta
from pathlib import Path
from uuid import uuid4

import pytest
from quri_chat_core.domain.entities.message import Message
from quri_chat_core.domain.errors import ThreadNotFoundError
from quri_chat_core.domain.trace.trace import Trace
from quri_chat_core.domain.trace.trace_id import TraceId
from quri_chat_core.domain.trace.trace_step import ThoughtStep
from quri_chat_core.domain.trace.trace_step_id import TraceStepId
from quri_chat_core.domain.value_objects.message_focus import MaterialPassage
from quri_chat_core.domain.value_objects.message_id import MessageId
from quri_chat_core.domain.value_objects.message_role import MessageRole
from quri_chat_core.domain.value_objects.parent_ref import RootParent, SequenceParent
from quri_chat_core.domain.value_objects.sequence_id import SequenceId
from quri_chat_core.domain.value_objects.user_id import UserId

from src.infrastructure.chat_db import init_chat_db
from src.infrastructure.repositories.thread_repository import SqliteThreadRepository

USER = UserId(value="local-user")


@pytest.fixture
def chat_db(tmp_path: Path) -> sqlite3.Connection:
    return init_chat_db(tmp_path / "chat.sqlite")


@pytest.fixture
def repo(chat_db: sqlite3.Connection) -> SqliteThreadRepository:
    return SqliteThreadRepository(chat_db)


def _pair(
    user_content: str, asst_content: str, when: datetime | None = None
) -> tuple[Message, ...]:
    """1往復（user + assistant）を作る。created_at の安定ソート検証用に時刻を渡せる。"""
    ts = when or datetime.now(UTC)
    return (
        Message(
            id=MessageId(value=uuid4()), role=MessageRole.USER, content=user_content, sent_at=ts
        ),
        Message(
            id=MessageId(value=uuid4()),
            role=MessageRole.ASSISTANT,
            content=asst_content,
            sent_at=ts + timedelta(seconds=1),
        ),
    )


class TestTreeConstruction:
    async def test_通常送信の連続で親子チェーンが作られる(
        self, repo: SqliteThreadRepository
    ) -> None:
        thread = await repo.create_thread(USER, "chain")
        seq1 = await repo.add_sequence_with_messages(thread.id, _pair("q1", "a1"))
        seq2 = await repo.add_sequence_with_messages(thread.id, _pair("q2", "a2"))

        found = await repo.get_thread_by_external_id(thread.id, USER)
        assert found is not None
        # アクティブパスは root→leaf の1本道
        assert [s.id for s in found.sequences] == [seq1.id, seq2.id]
        # seq2 の親は seq1
        assert found.sequences[1].parent_sequence_id == seq1.id
        # root の親は None
        assert found.sequences[0].parent_sequence_id is None
        # current_leaf は末端 seq2
        assert found.current_leaf_sequence_id == seq2.id

    async def test_add_sequenceの戻り値にparentが載る(self, repo: SqliteThreadRepository) -> None:
        thread = await repo.create_thread(USER, "ret")
        seq1 = await repo.add_sequence_with_messages(thread.id, _pair("q1", "a1"))
        seq2 = await repo.add_sequence_with_messages(thread.id, _pair("q2", "a2"))
        assert seq1.parent_sequence_id is None
        assert seq2.parent_sequence_id == seq1.id


class TestEditCreatesSibling:
    async def test_編集で同じ親を持つ兄弟バージョンが作られる(
        self, repo: SqliteThreadRepository
    ) -> None:
        thread = await repo.create_thread(USER, "edit")
        t0 = datetime(2026, 6, 1, tzinfo=UTC)
        seq1 = await repo.add_sequence_with_messages(thread.id, _pair("q1", "a1", t0))
        # seq2 を作成（編集元）。戻り値は使わず、編集後に seq1→seq2' へ移ることを検証する
        await repo.add_sequence_with_messages(
            thread.id, _pair("q2", "a2", t0 + timedelta(minutes=1))
        )
        # seq2 を編集 = seq2 と同じ親(seq1)を持つ兄弟 seq2' を作る
        seq2b = await repo.add_sequence_with_messages(
            thread.id,
            _pair("q2-edited", "a2-edited", t0 + timedelta(minutes=2)),
            parent=SequenceParent(sequence_id=seq1.id),
        )
        assert seq2b.parent_sequence_id == seq1.id

        found = await repo.get_thread_by_external_id(thread.id, USER)
        assert found is not None
        # 編集後のアクティブパスは seq1 → seq2'（seq2 は経路外）
        assert [s.id for s in found.sequences] == [seq1.id, seq2b.id]
        assert found.current_leaf_sequence_id == seq2b.id

    async def test_兄弟のsiblingメタデータが導出される(self, repo: SqliteThreadRepository) -> None:
        thread = await repo.create_thread(USER, "siblings")
        t0 = datetime(2026, 6, 1, tzinfo=UTC)
        seq1 = await repo.add_sequence_with_messages(thread.id, _pair("q1", "a1", t0))
        seq2 = await repo.add_sequence_with_messages(
            thread.id,
            _pair("q2", "a2", t0 + timedelta(minutes=1)),
            parent=SequenceParent(sequence_id=seq1.id),
        )
        seq2b = await repo.add_sequence_with_messages(
            thread.id,
            _pair("q2b", "a2b", t0 + timedelta(minutes=2)),
            parent=SequenceParent(sequence_id=seq1.id),
        )

        found = await repo.get_thread_by_external_id(thread.id, USER)
        assert found is not None
        # アクティブパス末端 = seq2b（最後に作った枝）
        leaf = found.sequences[-1]
        assert leaf.id == seq2b.id
        assert leaf.sibling_count == 2
        # created_at, id 昇順で seq2(index0), seq2b(index1)
        assert leaf.sibling_index == 1
        assert leaf.sibling_ids is not None
        assert list(leaf.sibling_ids) == [seq2.id, seq2b.id]
        # sibling_ids[sibling_index] は自分自身
        assert leaf.sibling_ids[leaf.sibling_index] == seq2b.id
        # 兄弟が1件の root は sibling_count=1
        root = found.sequences[0]
        assert root.sibling_count == 1
        assert root.sibling_index == 0


class TestEditParentValidation:
    async def test_存在しない親を指定するとThreadNotFound(
        self, repo: SqliteThreadRepository
    ) -> None:
        thread = await repo.create_thread(USER, "bad-parent")
        await repo.add_sequence_with_messages(thread.id, _pair("q1", "a1"))
        with pytest.raises(ThreadNotFoundError):
            await repo.add_sequence_with_messages(
                thread.id,
                _pair("q2", "a2"),
                parent=SequenceParent(sequence_id=SequenceId(value=uuid4())),
            )

    async def test_別スレッドの親を指定するとThreadNotFound(
        self, repo: SqliteThreadRepository
    ) -> None:
        thread_a = await repo.create_thread(USER, "A")
        thread_b = await repo.create_thread(USER, "B")
        seq_a = await repo.add_sequence_with_messages(thread_a.id, _pair("qa", "aa"))
        with pytest.raises(ThreadNotFoundError):
            await repo.add_sequence_with_messages(
                thread_b.id, _pair("qb", "ab"), parent=SequenceParent(sequence_id=seq_a.id)
            )

    async def test_親不在で失敗したときsequenceもmessageも保存されない(
        self, repo: SqliteThreadRepository, chat_db: sqlite3.Connection
    ) -> None:
        thread = await repo.create_thread(USER, "atomic")
        await repo.add_sequence_with_messages(thread.id, _pair("q1", "a1"))
        with pytest.raises(ThreadNotFoundError):
            await repo.add_sequence_with_messages(
                thread.id,
                _pair("q2", "a2"),
                parent=SequenceParent(sequence_id=SequenceId(value=uuid4())),
            )
        seq_count = chat_db.execute("SELECT COUNT(*) AS c FROM sequences").fetchone()["c"]
        msg_count = chat_db.execute("SELECT COUNT(*) AS c FROM messages").fetchone()["c"]
        assert seq_count == 1
        assert msg_count == 2


class TestRootParentEdit:
    """第一階層（root 直下）の編集: 仮想 root を親とする兄弟バージョン作成

    sequence tree は「すべての第一階層 sequence を子に持つ仮想 root ノード」を頂点と
    する単一の木であり、第一階層の編集は RootParent 指定で root の下に兄弟を作る。
    """

    async def test_RootParentで第一階層の兄弟バージョンが作られる(
        self, repo: SqliteThreadRepository
    ) -> None:
        thread = await repo.create_thread(USER, "root-edit")
        t0 = datetime(2026, 6, 1, tzinfo=UTC)
        seq1 = await repo.add_sequence_with_messages(thread.id, _pair("q1", "a1", t0))
        await repo.add_sequence_with_messages(
            thread.id, _pair("q2", "a2", t0 + timedelta(minutes=1))
        )
        # 第一階層 seq1 を編集 = 仮想 root を親とする兄弟 seq1' を作る
        seq1b = await repo.add_sequence_with_messages(
            thread.id,
            _pair("q1-edited", "a1-edited", t0 + timedelta(minutes=2)),
            parent=RootParent(),
        )
        assert seq1b.parent_sequence_id is None  # root 直下

        found = await repo.get_thread_by_external_id(thread.id, USER)
        assert found is not None
        # アクティブパスは seq1' のみ（seq1 → seq2 の枝は経路外）
        assert [s.id for s in found.sequences] == [seq1b.id]
        assert found.current_leaf_sequence_id == seq1b.id
        # 第一階層同士は仮想 root を共通の親とする兄弟（created_at, id 昇順）
        head = found.sequences[0]
        assert head.sibling_count == 2
        assert head.sibling_index == 1
        assert head.sibling_ids is not None
        assert list(head.sibling_ids) == [seq1.id, seq1b.id]

    async def test_RootParent編集後も切替で元の第一階層バージョンと配下が復元される(
        self, repo: SqliteThreadRepository
    ) -> None:
        thread = await repo.create_thread(USER, "root-switch")
        t0 = datetime(2026, 6, 1, tzinfo=UTC)
        seq1 = await repo.add_sequence_with_messages(thread.id, _pair("q1", "a1", t0))
        seq2 = await repo.add_sequence_with_messages(
            thread.id, _pair("q2", "a2", t0 + timedelta(minutes=1))
        )
        await repo.add_sequence_with_messages(
            thread.id,
            _pair("q1-edited", "a1-edited", t0 + timedelta(minutes=2)),
            parent=RootParent(),
        )
        # 元の第一階層バージョン seq1 へ切替 → active_child(=seq2) を下ってページ位置復元
        await repo.set_active_sequence(thread.id, seq1.id, USER)

        found = await repo.get_thread_by_external_id(thread.id, USER)
        assert found is not None
        assert found.current_leaf_sequence_id == seq2.id
        assert [s.id for s in found.sequences] == [seq1.id, seq2.id]

    async def test_新規スレッドの初回送信はRootParent指定でも通常送信と同じ結果(
        self, repo: SqliteThreadRepository
    ) -> None:
        # 「初回送信 = root を親とする sequence 作成」の同一操作性（区別する理由が無い）
        thread = await repo.create_thread(USER, "root-first")
        seq1 = await repo.add_sequence_with_messages(
            thread.id, _pair("q1", "a1"), parent=RootParent()
        )
        assert seq1.parent_sequence_id is None

        found = await repo.get_thread_by_external_id(thread.id, USER)
        assert found is not None
        assert [s.id for s in found.sequences] == [seq1.id]
        assert found.current_leaf_sequence_id == seq1.id
        assert found.sequences[0].sibling_count == 1


class TestGetAncestorPath:
    async def test_子から_rootまでの祖先パスを昇順で返す(
        self, repo: SqliteThreadRepository
    ) -> None:
        thread = await repo.create_thread(USER, "anc")
        seq1 = await repo.add_sequence_with_messages(thread.id, _pair("q1", "a1"))
        seq2 = await repo.add_sequence_with_messages(thread.id, _pair("q2", "a2"))
        path = await repo.get_ancestor_path(thread.id, seq2.id, USER)
        assert path is not None
        assert [s.id for s in path] == [seq1.id, seq2.id]  # root 先頭
        # メッセージも復元される（編集モードの文脈構築に使うため）
        assert path[0].messages[0].content == "q1"

    async def test_root指定は自分1件を返す(self, repo: SqliteThreadRepository) -> None:
        thread = await repo.create_thread(USER, "anc-root")
        seq1 = await repo.add_sequence_with_messages(thread.id, _pair("q1", "a1"))
        path = await repo.get_ancestor_path(thread.id, seq1.id, USER)
        assert path is not None
        assert [s.id for s in path] == [seq1.id]

    async def test_存在しないsequenceはNoneを返す(self, repo: SqliteThreadRepository) -> None:
        thread = await repo.create_thread(USER, "anc-missing")
        result = await repo.get_ancestor_path(thread.id, SequenceId(value=uuid4()), USER)
        assert result is None

    async def test_別スレッドのsequenceはNoneを返す(self, repo: SqliteThreadRepository) -> None:
        thread_a = await repo.create_thread(USER, "A")
        thread_b = await repo.create_thread(USER, "B")
        seq_a = await repo.add_sequence_with_messages(thread_a.id, _pair("qa", "aa"))
        result = await repo.get_ancestor_path(thread_b.id, seq_a.id, USER)
        assert result is None


class TestSetActiveSequence:
    async def test_切替でcurrent_leafと経路上のactive_childが更新される(
        self, repo: SqliteThreadRepository
    ) -> None:
        thread = await repo.create_thread(USER, "switch")
        t0 = datetime(2026, 6, 1, tzinfo=UTC)
        seq1 = await repo.add_sequence_with_messages(thread.id, _pair("q1", "a1", t0))
        seq2 = await repo.add_sequence_with_messages(
            thread.id,
            _pair("q2", "a2", t0 + timedelta(minutes=1)),
            parent=SequenceParent(sequence_id=seq1.id),
        )
        # seq2 の兄弟 seq2b を作り leaf=seq2b にする（戻り値は使わない）
        await repo.add_sequence_with_messages(
            thread.id,
            _pair("q2b", "a2b", t0 + timedelta(minutes=2)),
            parent=SequenceParent(sequence_id=seq1.id),
        )
        # 現在 leaf=seq2b。seq2 へ切替
        await repo.set_active_sequence(thread.id, seq2.id, USER)

        found = await repo.get_thread_by_external_id(thread.id, USER)
        assert found is not None
        assert found.current_leaf_sequence_id == seq2.id
        assert [s.id for s in found.sequences] == [seq1.id, seq2.id]

    async def test_切替はネストのページ位置を復元する(self, repo: SqliteThreadRepository) -> None:
        thread = await repo.create_thread(USER, "nested")
        t0 = datetime(2026, 6, 1, tzinfo=UTC)
        # seq1 → seq2 → seq3 のチェーン（seq2.active_child=seq3, leaf=seq3）
        seq1 = await repo.add_sequence_with_messages(thread.id, _pair("q1", "a1", t0))
        seq2 = await repo.add_sequence_with_messages(
            thread.id, _pair("q2", "a2", t0 + timedelta(minutes=1))
        )
        seq3 = await repo.add_sequence_with_messages(
            thread.id, _pair("q3", "a3", t0 + timedelta(minutes=2))
        )
        # seq2 を編集して兄弟 seq2b を作り、表示を seq1→seq2b の枝へ移す（leaf=seq2b）
        await repo.add_sequence_with_messages(
            thread.id,
            _pair("q2b", "a2b", t0 + timedelta(minutes=3)),
            parent=SequenceParent(sequence_id=seq1.id),
        )
        # seq2 へ切替で戻すと、seq2 の active_child(=seq3) を下って seq3 が末端として復元される
        await repo.set_active_sequence(thread.id, seq2.id, USER)

        found = await repo.get_thread_by_external_id(thread.id, USER)
        assert found is not None
        assert found.current_leaf_sequence_id == seq3.id
        assert [s.id for s in found.sequences] == [seq1.id, seq2.id, seq3.id]

    async def test_別スレッドのsequenceへの切替はThreadNotFound(
        self, repo: SqliteThreadRepository
    ) -> None:
        thread_a = await repo.create_thread(USER, "A")
        thread_b = await repo.create_thread(USER, "B")
        seq_a = await repo.add_sequence_with_messages(thread_a.id, _pair("qa", "aa"))
        with pytest.raises(ThreadNotFoundError):
            await repo.set_active_sequence(thread_b.id, seq_a.id, USER)

    async def test_存在しないsequenceへの切替はThreadNotFound(
        self, repo: SqliteThreadRepository
    ) -> None:
        thread = await repo.create_thread(USER, "missing")
        await repo.add_sequence_with_messages(thread.id, _pair("q1", "a1"))
        with pytest.raises(ThreadNotFoundError):
            await repo.set_active_sequence(thread.id, SequenceId(value=uuid4()), USER)


class TestAddSequenceSiblingMetadata:
    """作成直後の sequence に付く sibling メタデータ（issue #113）

    ストリーム完了時に SSE で配信するバージョン分岐メタデータの供給元。
    read 経路（get_thread_by_external_id）が同じ sequence について返す値と
    一致していないと、送信直後だけ ``n / m`` がずれるため一致まで検証する。
    """

    async def test_新規スレッドの初回送信は親なしの単独兄弟になる(
        self, repo: SqliteThreadRepository
    ) -> None:
        thread = await repo.create_thread(USER, "first")
        seq1 = await repo.add_sequence_with_messages(thread.id, _pair("q1", "a1"))

        assert seq1.parent_sequence_id is None
        assert seq1.sibling_index == 0
        assert seq1.sibling_count == 1
        assert seq1.sibling_ids == (seq1.id,)

    async def test_通常送信は直前の末端を親とする単独兄弟になる(
        self, repo: SqliteThreadRepository
    ) -> None:
        thread = await repo.create_thread(USER, "append")
        t0 = datetime(2026, 6, 1, tzinfo=UTC)
        seq1 = await repo.add_sequence_with_messages(thread.id, _pair("q1", "a1", t0))
        seq2 = await repo.add_sequence_with_messages(
            thread.id, _pair("q2", "a2", t0 + timedelta(minutes=1))
        )

        assert seq2.parent_sequence_id == seq1.id
        assert seq2.sibling_index == 0
        assert seq2.sibling_count == 1
        assert seq2.sibling_ids == (seq2.id,)

    async def test_編集の戻り値の兄弟メタデータが読み出しと一致する(
        self, repo: SqliteThreadRepository
    ) -> None:
        thread = await repo.create_thread(USER, "edit-return")
        t0 = datetime(2026, 6, 1, tzinfo=UTC)
        seq1 = await repo.add_sequence_with_messages(thread.id, _pair("q1", "a1", t0))
        seq2 = await repo.add_sequence_with_messages(
            thread.id, _pair("q2", "a2", t0 + timedelta(minutes=1))
        )
        seq2b = await repo.add_sequence_with_messages(
            thread.id,
            _pair("q2b", "a2b", t0 + timedelta(minutes=2)),
            parent=SequenceParent(sequence_id=seq1.id),
        )

        # 経路外の seq2 を含む全兄弟が created_at, id 昇順で載る
        assert seq2b.sibling_index == 1
        assert seq2b.sibling_count == 2
        assert seq2b.sibling_ids == (seq2.id, seq2b.id)

        found = await repo.get_thread_by_external_id(thread.id, USER)
        assert found is not None
        leaf = found.sequences[-1]
        assert leaf.id == seq2b.id
        assert (leaf.sibling_index, leaf.sibling_count, leaf.sibling_ids) == (
            seq2b.sibling_index,
            seq2b.sibling_count,
            seq2b.sibling_ids,
        )

    async def test_第一階層の編集は既存の第一階層を兄弟に含む(
        self, repo: SqliteThreadRepository
    ) -> None:
        thread = await repo.create_thread(USER, "root-edit")
        t0 = datetime(2026, 6, 1, tzinfo=UTC)
        seq1 = await repo.add_sequence_with_messages(thread.id, _pair("q1", "a1", t0))
        seq1b = await repo.add_sequence_with_messages(
            thread.id,
            _pair("q1b", "a1b", t0 + timedelta(minutes=1)),
            parent=RootParent(),
        )

        assert seq1b.parent_sequence_id is None
        assert seq1b.sibling_index == 1
        assert seq1b.sibling_count == 2
        assert seq1b.sibling_ids == (seq1.id, seq1b.id)


class TestAddAnswer:
    """質問だけで作った sequence に、あとから回答を足す"""

    async def test_回答は質問と同じsequenceに入る(self, repo: SqliteThreadRepository) -> None:
        thread = await repo.create_thread(USER, "answer")
        question, answer = _pair("q1", "a1")
        sequence = await repo.add_sequence_with_messages(thread.id, (question,))

        await repo.add_answer(thread.id, sequence.id, answer, trace=None)

        fetched = await repo.get_thread_by_external_id(thread.id, USER)
        assert fetched is not None
        assert [(s.id, s.messages) for s in fetched.sequences] == [
            (sequence.id, (question, answer))
        ]

    async def test_別スレッドのsequenceには足せない(self, repo: SqliteThreadRepository) -> None:
        thread = await repo.create_thread(USER, "a")
        other = await repo.create_thread(USER, "b")
        question, answer = _pair("q1", "a1")
        sequence = await repo.add_sequence_with_messages(thread.id, (question,))

        with pytest.raises(ThreadNotFoundError):
            await repo.add_answer(other.id, sequence.id, answer, trace=None)

        fetched = await repo.get_thread_by_external_id(thread.id, USER)
        assert fetched is not None
        assert fetched.sequences[0].messages == (question,)


class TestSaveTrace:
    """答え終える前に、質問だけの sequence にトレースを保存する"""

    @staticmethod
    def _trace(content: str) -> Trace:
        step = ThoughtStep(id=TraceStepId(value=uuid4()), content=content)
        return Trace(id=TraceId(value=uuid4()), steps=(step,))

    async def test_保存し直すと新しいトレースに置き換わる(
        self, repo: SqliteThreadRepository
    ) -> None:
        thread = await repo.create_thread(USER, "trace")
        question, _ = _pair("q1", "a1")
        sequence = await repo.add_sequence_with_messages(thread.id, (question,))
        latest = self._trace("2つ目")

        await repo.save_trace(thread.id, sequence.id, self._trace("1つ目"))
        await repo.save_trace(thread.id, sequence.id, latest)

        fetched = await repo.get_thread_by_external_id(thread.id, USER)
        assert fetched is not None
        [saved] = fetched.sequences
        assert saved.messages == (question,)
        assert saved.trace is not None
        assert saved.trace.steps == latest.steps

    async def test_別スレッドのsequenceには保存できない(self, repo: SqliteThreadRepository) -> None:
        thread = await repo.create_thread(USER, "a")
        other = await repo.create_thread(USER, "b")
        question, _ = _pair("q1", "a1")
        sequence = await repo.add_sequence_with_messages(thread.id, (question,))
        trace = self._trace("別")

        with pytest.raises(ThreadNotFoundError):
            await repo.save_trace(other.id, sequence.id, trace)

        fetched = await repo.get_thread_by_external_id(thread.id, USER)
        assert fetched is not None
        assert fetched.sequences[0].trace is None


async def test_選んだ文の表がない会話を開き直して編集前後の質問を読める(
    tmp_path: Path, chat_db: sqlite3.Connection, repo: SqliteThreadRepository
) -> None:
    thread = await repo.create_thread(USER, "編集した会話")
    original = await repo.add_sequence_with_messages(thread.id, _pair("元の質問", "回答"))
    edited = await repo.add_sequence_with_messages(
        thread.id, _pair("編集後", "回答"), parent=RootParent()
    )
    # 選んだ文を保存する前の版と同じ構成に戻す。
    chat_db.execute("DROP TABLE message_focus")
    chat_db.close()

    with closing(init_chat_db(tmp_path / "chat.sqlite")) as reopened:
        restored = SqliteThreadRepository(reopened)
        for sequence in (edited, original):
            await restored.set_active_sequence(thread.id, sequence.id, USER)
            found = await restored.get_thread_by_external_id(thread.id, USER)
            assert found is not None
            assert found.sequences[0].messages == sequence.messages


async def test_質問の保存結果にも選んだ文とページが残る(repo: SqliteThreadRepository) -> None:
    thread = await repo.create_thread(USER, "選んだ文")
    question, answer = _pair("質問", "回答")
    passage = MaterialPassage(material_id=uuid4(), page_number=1, text="選んだ文")
    sequence = await repo.add_sequence_with_messages(
        thread.id, (replace(question, focus=passage), answer)
    )
    assert sequence.messages[0].focus == passage
    assert sequence.messages[1].focus is None
