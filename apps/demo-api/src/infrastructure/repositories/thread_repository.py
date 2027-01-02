"""会話とユーザー設定を chat.sqlite に保存する

表は infrastructure/chat_db.py が作る。
"""

import asyncio
import json
import sqlite3
from collections.abc import Callable
from dataclasses import replace
from datetime import UTC, datetime
from threading import Lock
from typing import Any, TypeVar, assert_never, override
from uuid import UUID, uuid4

from quri_chat_core.domain.entities.message import Message
from quri_chat_core.domain.entities.sequence import Sequence
from quri_chat_core.domain.entities.thread import Thread
from quri_chat_core.domain.errors import (
    CorruptMessageDataError,
    CorruptTraceDataError,
    MessageNotFoundError,
    ThreadCreationFailedError,
    ThreadNotFoundError,
)
from quri_chat_core.domain.thread_repository import ThreadRepository
from quri_chat_core.domain.thread_summary import ThreadSummary
from quri_chat_core.domain.trace.trace import Trace
from quri_chat_core.domain.trace.trace_id import TraceId
from quri_chat_core.domain.trace.trace_step import ThoughtStep, ToolCallStep
from quri_chat_core.domain.trace.trace_step import TraceStep as DomainTraceStep
from quri_chat_core.domain.trace.trace_step_id import TraceStepId
from quri_chat_core.domain.value_objects.context_reference import (
    ContextReference,
    MaterialReference,
    ProbingResultReference,
)
from quri_chat_core.domain.value_objects.message_feedback_type import MessageFeedbackType
from quri_chat_core.domain.value_objects.message_focus import (
    MaterialPage,
    MaterialPassage,
    MaterialRegion,
    MessageFocus,
    PageBox,
)
from quri_chat_core.domain.value_objects.message_id import MessageId
from quri_chat_core.domain.value_objects.message_role import MessageRole
from quri_chat_core.domain.value_objects.parent_ref import (
    ParentRef,
    SequenceParent,
)
from quri_chat_core.domain.value_objects.recall_question import RecallTalk
from quri_chat_core.domain.value_objects.scope import CourseScope, LectureScope, Scope
from quri_chat_core.domain.value_objects.sequence_id import SequenceId
from quri_chat_core.domain.value_objects.sequence_type import SequenceType
from quri_chat_core.domain.value_objects.source_document import SourceDocument
from quri_chat_core.domain.value_objects.thread_id import ThreadId
from quri_chat_core.domain.value_objects.user_id import UserId

from src.application.focus_questions import Decision, Explanation, NotFocusExplanationError

Result = TypeVar("Result")


def _message_focus(row: sqlite3.Row) -> MessageFocus | None:
    if row["material_id"] is None:
        return None
    material_id = UUID(row["material_id"])
    if row["page_focus_id"] is not None:
        return MaterialPage(material_id, row["page_number"])
    if row["text"] is not None:
        return MaterialPassage(material_id, row["page_number"], row["text"])
    box = PageBox(row["box_left"], row["box_top"], row["width"], row["height"])
    return MaterialRegion(material_id, row["page_number"], box)


# 日時の変換


def _now_str() -> str:
    return datetime.now(UTC).isoformat()


def _parse_dt(s: str) -> datetime:
    dt = datetime.fromisoformat(s)
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=UTC)
    return dt


# スコープと JSON の変換


def _scope_to_json(scope: Scope | None) -> str | None:
    if scope is None:
        return None
    if isinstance(scope, CourseScope):
        return json.dumps({"type": "course", "course_slug": scope.course_slug})
    return json.dumps(
        {
            "type": "lecture",
            "course_slug": scope.course_slug,
            "lecture_slug": scope.lecture_slug,
        }
    )


def _json_to_scope(s: str | None) -> Scope | None:
    if s is None:
        return None
    data = json.loads(s)
    if data.get("type") == "course":
        return CourseScope(course_slug=data["course_slug"])
    if data.get("type") == "lecture":
        return LectureScope(course_slug=data["course_slug"], lecture_slug=data["lecture_slug"])
    return None


# 引用・参照と JSON の変換


def _citations_to_json(citations: tuple[SourceDocument, ...]) -> str | None:
    """SourceDocument タプルを JSON 文字列に変換する。

    安定したフィールドのみ永続化する: source_type, media_type, title, excerpt,
    material_id, page_number。document_type / source_uri は永続化せず、読み取り時は
    SourceDocument のデフォルト（file / 空文字）に戻る。
    """
    if not citations:
        return None
    return json.dumps(
        [
            {
                "source_type": c.source_type,
                "media_type": c.media_type,
                "title": c.title,
                "excerpt": c.excerpt,
                "material_id": str(c.material_id),
                "page_number": c.page_number,
            }
            for c in citations
        ]
    )


def _json_to_citations(s: str | None, message_id: UUID) -> tuple[SourceDocument, ...]:
    """JSON 文字列を SourceDocument タプルへ復元する。

    document_type / source_uri は永続化されていないため SourceDocument のデフォルト値
    （file / 空文字）に戻る。旧形式に document_type / source_uri が含まれていても無視する。
    """
    if s is None:
        return ()
    try:
        data = json.loads(s)
        return tuple(
            SourceDocument(
                source_type=item["source_type"],
                media_type=item["media_type"],
                title=item["title"],
                excerpt=item["excerpt"],
                material_id=UUID(item["material_id"]),
                page_number=item.get("page_number"),
            )
            for item in data
        )
    except (KeyError, TypeError, ValueError) as e:
        raise CorruptMessageDataError(
            MessageId(value=message_id), f"citations JSON のパースに失敗: {e}"
        ) from e


def _references_to_json(references: tuple[ContextReference, ...]) -> str | None:
    if not references:
        return None
    rows: list[dict[str, Any]] = []
    for ref in references:
        if isinstance(ref, MaterialReference):
            rows.append({"type": "material", "material_id": str(ref.material_id)})
        else:
            rows.append(
                {
                    "type": "probing_result",
                    "probing_result_id": str(ref.probing_result_id),
                }
            )
    return json.dumps(rows)


def _json_to_references(s: str | None) -> tuple[ContextReference, ...]:
    if s is None:
        return ()
    data = json.loads(s)
    refs: list[ContextReference] = []
    for item in data:
        if item.get("type") == "material":
            refs.append(MaterialReference(material_id=UUID(item["material_id"])))
        elif item.get("type") == "probing_result":
            refs.append(ProbingResultReference(probing_result_id=UUID(item["probing_result_id"])))
    return tuple(refs)


# トレースと JSON の変換


def _trace_to_json(trace: Trace | None) -> str | None:
    if trace is None:
        return None
    steps: list[dict[str, Any]] = []
    for step in trace.steps:
        if isinstance(step, ThoughtStep):
            steps.append({"type": "thought", "id": str(step.id.value), "content": step.content})
        elif isinstance(step, ToolCallStep):
            steps.append(
                {
                    "type": "tool_call",
                    "id": str(step.id.value),
                    "tool_call_id": step.tool_call_id,
                    "tool_name": step.tool_name,
                    "input": step.input,
                    "output": step.output,
                }
            )
    return json.dumps(steps)


def _json_to_trace(s: str | None, sequence_id: UUID) -> Trace | None:
    if s is None:
        return None
    try:
        data = json.loads(s)
        steps: list[DomainTraceStep] = []
        for item in data:
            step_type = item["type"]
            step_id = TraceStepId(value=UUID(item["id"]))
            if step_type == "thought":
                steps.append(ThoughtStep(id=step_id, content=item["content"]))
            elif step_type == "tool_call":
                steps.append(
                    ToolCallStep(
                        id=step_id,
                        tool_call_id=item["tool_call_id"],
                        tool_name=item["tool_name"],
                        input=item.get("input", {}),
                        output=item.get("output", {}),
                    )
                )
            else:
                raise CorruptTraceDataError(
                    SequenceId(value=sequence_id), f"未知の trace step type: {step_type!r}"
                )
    except (KeyError, TypeError, ValueError, AttributeError) as e:
        raise CorruptTraceDataError(
            SequenceId(value=sequence_id), f"trace_steps JSON のパースに失敗: {e}"
        ) from e
    if not steps:
        return None
    return Trace(id=TraceId(value=sequence_id), steps=tuple(steps))


# sequence の木の読み出し


def _path_from_root(leaf: int, seq_by_internal: dict[int, sqlite3.Row]) -> list[int]:
    """leaf から親をたどった内部 id を、root を先頭にして返す"""
    path: list[int] = []
    node: int | None = leaf
    while node is not None and node in seq_by_internal:
        path.append(node)
        node = seq_by_internal[node]["parent_sequence_id"]
    path.reverse()
    return path


def _active_leaf(start: int, sequences: dict[int, sqlite3.Row]) -> int:
    leaf = start
    while (child := sequences[leaf]["active_child_sequence_id"]) in sequences:
        leaf = child
    return leaf


def _to_sequence(
    internal_id: int,
    seq_by_internal: dict[int, sqlite3.Row],
    messages_by_seq: dict[int, list[Message]],
) -> Sequence:
    row = seq_by_internal[internal_id]
    external_id = UUID(row["external_id"])
    parent_internal = row["parent_sequence_id"]
    return Sequence(
        id=SequenceId(value=external_id),
        type=SequenceType.LEARNER_QUESTION,
        messages=tuple(messages_by_seq.get(internal_id, [])),
        trace=_json_to_trace(row["trace_steps"], external_id),
        parent_sequence_id=(
            SequenceId(value=UUID(seq_by_internal[parent_internal]["external_id"]))
            if parent_internal is not None
            else None
        ),
    )


# リポジトリの実装


class SqliteThreadRepository(ThreadRepository):
    """ThreadRepository Protocol の SQLite 実装。会話と同じ接続とロックで、ユーザー設定も読み書きする。

    1 人の利用者の会話だけを持つ DB に使うため、user_sub は受け取るが使わない。
    """

    def __init__(self, conn: sqlite3.Connection):
        self._conn = conn
        self._connection_lock = Lock()

    async def _run(self, operation: Callable[..., Result], *args: Any) -> Result:
        return await asyncio.to_thread(self._run_locked, operation, *args)

    def _run_locked(self, operation: Callable[..., Result], *args: Any) -> Result:
        with self._connection_lock:
            return operation(*args)

    # ThreadRepository のメソッド（同期の実装を別スレッドで動かす）

    @override
    async def create_thread(
        self, user_sub: UserId, title: str, scope: Scope | None = None
    ) -> Thread:
        return await self._run(self._create_thread_sync, title, scope)

    @override
    async def get_thread_by_external_id(
        self, external_id: ThreadId, user_sub: UserId
    ) -> Thread | None:
        return await self._run(self._get_thread_sync, external_id.value)

    @override
    async def list_threads_by_user(
        self, user_sub: UserId, limit: int | None = None
    ) -> tuple[ThreadSummary, ...]:
        return await self._run(self._list_threads_sync, limit)

    @override
    async def add_sequence_with_messages(
        self,
        thread_external_id: ThreadId,
        messages: tuple[Message, ...],
        trace: Trace | None = None,
        parent: ParentRef | None = None,
    ) -> Sequence:
        return await self._run(
            self._add_sequence_sync,
            thread_external_id.value,
            messages,
            trace,
            parent,
        )

    async def add_answer(
        self,
        thread_external_id: ThreadId,
        sequence_id: SequenceId,
        answer: Message,
        trace: Trace | None,
    ) -> None:
        """質問だけで作った sequence に、回答とトレースを 1 つのトランザクションで足す

        Raises:
            ThreadNotFoundError: sequence が存在しないか、当該スレッドに属さない場合
        """
        return await self._run(
            self._add_answer_sync, thread_external_id.value, sequence_id.value, answer, trace
        )

    async def save_trace(
        self, thread_external_id: ThreadId, sequence_id: SequenceId, trace: Trace | None
    ) -> None:
        """sequence のトレースを置き換える

        Raises:
            ThreadNotFoundError: sequence が存在しないか、当該スレッドに属さない場合
        """
        return await self._run(
            self._save_trace_sync, thread_external_id.value, sequence_id.value, trace
        )

    @override
    async def get_ancestor_path(
        self, thread_external_id: ThreadId, sequence_id: SequenceId, user_sub: UserId
    ) -> tuple[Sequence, ...] | None:
        return await self._run(
            self._get_ancestor_path_sync, thread_external_id.value, sequence_id.value
        )

    @override
    async def set_active_sequence(
        self, thread_external_id: ThreadId, sequence_id: SequenceId, user_sub: UserId
    ) -> None:
        return await self._run(
            self._set_active_sequence_sync, thread_external_id.value, sequence_id.value
        )

    @override
    async def update_thread_scope(
        self, external_id: ThreadId, user_sub: UserId, scope: Scope | None
    ) -> None:
        return await self.update_thread(external_id, user_sub, scope=scope, update_scope=True)

    @override
    async def update_thread(
        self,
        external_id: ThreadId,
        user_sub: UserId,
        *,
        scope: Scope | None = None,
        update_scope: bool = False,
        title: str | None = None,
    ) -> None:
        return await self._run(
            self._update_thread_sync,
            external_id.value,
            scope,
            update_scope,
            title,
        )

    @override
    async def get_message_owned_by(
        self, message_external_id: MessageId, user_sub: UserId
    ) -> Message | None:
        return await self._run(self._get_message_sync, message_external_id.value)

    @override
    async def save_message(self, message: Message, user_sub: UserId) -> None:
        return await self._run(self._save_message_sync, message)

    async def get_explanation(self, message_id: MessageId) -> Explanation | Decision:
        return await self._run(self._get_explanation_sync, message_id)

    async def get_explanation_focus(self, message_id: MessageId) -> MessageFocus:
        """説明の後に問いを作ったかにかかわらず、元の質問の対象を返す。"""
        _, focus = await self._run(self._explanation_source, message_id)
        return focus

    async def get_recall_talks(
        self, focus: MessageFocus, explanation_id: MessageId | None
    ) -> tuple[list[RecallTalk], datetime | None]:
        return await self._run(self._recall_talks, focus, explanation_id)

    def _recall_talks(
        self, focus: MessageFocus, explanation_id: MessageId | None
    ) -> tuple[list[RecallTalk], datetime | None]:
        if explanation_id is not None:
            anchor = self._conn.execute(
                """SELECT s.id, s.thread_id FROM sequences s
                   JOIN messages a ON a.sequence_id=s.id AND a.role='assistant'
                   WHERE a.external_id=?""",
                (str(explanation_id.value),),
            ).fetchone()
        elif isinstance(focus, MaterialPassage):
            # 最後の説明が閉じた枝にあっても、渡すのは開いている枝の話だけにする。
            anchor = self._conn.execute(
                """SELECT t.current_leaf_sequence_id AS id, t.id AS thread_id FROM message_focus f
                   JOIN messages q ON q.id=f.message_id
                   JOIN sequences s ON s.id=q.sequence_id
                   JOIN threads t ON t.id=s.thread_id
                   JOIN messages a ON a.sequence_id=s.id AND a.role='assistant'
                   WHERE f.material_id=? AND f.page_number=? AND f.text=?
                   ORDER BY a.sent_at DESC, a.id DESC LIMIT 1""",
                (str(focus.material_id), focus.page_number, focus.text),
            ).fetchone()
        else:
            return [], None
        if anchor is None:
            return [], None

        # 別の枝に移っていても、残した説明の先だけは最後に開いた側をたどる。
        rows = self._conn.execute(
            "SELECT id, parent_sequence_id, active_child_sequence_id FROM sequences WHERE thread_id=?",
            (anchor["thread_id"],),
        )
        sequences = {row["id"]: row for row in rows}
        messages = self._messages_by_sequence(anchor["thread_id"])
        leaf = _active_leaf(anchor["id"], sequences)
        talks = []
        until = None
        for seq in _path_from_root(leaf, sequences):
            pair = messages.get(seq, [])
            if len(pair) == 2 and pair[0].focus == focus and pair[1].role == MessageRole.ASSISTANT:
                talks.append(RecallTalk(pair[0].content, pair[1].content))
                until = pair[1].sent_at
        return talks, until

    def _explanation_source(self, message_id: MessageId) -> tuple[sqlite3.Row, MessageFocus]:
        row = self._conn.execute(
            """
            SELECT t.external_id AS thread_id, a.content AS explanation, q.content AS question,
                   g.message_id AS page_focus_id,
                   coalesce(f.material_id, r.material_id, g.material_id) AS material_id,
                   coalesce(f.page_number, r.page_number, g.page_number) AS page_number,
                   f.text, r.box_left, r.box_top, r.width, r.height, p.message_id, p.text AS passage_question
            FROM messages a
            JOIN sequences s ON s.id = a.sequence_id
            JOIN threads t ON t.id = s.thread_id
            LEFT JOIN messages q ON a.role = 'assistant' AND q.sequence_id = s.id AND q.role = 'user'
            LEFT JOIN message_focus f ON f.message_id = q.id
            LEFT JOIN message_region_focus r ON r.message_id = q.id
            LEFT JOIN message_page_focus g ON g.message_id = q.id
            LEFT JOIN passage_questions p ON p.message_id = a.id
            WHERE a.external_id = ?
            """,
            (str(message_id.value),),
        ).fetchone()
        if row is None:
            raise MessageNotFoundError(message_id)
        if (focus := _message_focus(row)) is None:
            raise NotFocusExplanationError
        return row, focus

    def _get_explanation_sync(self, message_id: MessageId) -> Explanation | Decision:
        row, focus = self._explanation_source(message_id)
        if row["message_id"] is not None:
            return Decision(row["passage_question"])
        return Explanation(
            ThreadId(UUID(row["thread_id"])),
            focus,
            row["question"],
            row["explanation"],
        )

    async def save_decision(self, message_id: MessageId, decision: Decision) -> None:
        await self._run(self._save_decision_sync, message_id, decision)

    def _save_decision_sync(self, message_id: MessageId, decision: Decision) -> None:
        with self._conn:
            self._conn.execute(
                "INSERT INTO passage_questions (message_id, text) "
                "SELECT id, ? FROM messages WHERE external_id = ?",
                (decision.text, str(message_id.value)),
            )

    async def get_display_locale(self) -> str:
        """display_locale を返す（デフォルト 'ja'）"""
        return await self._run(self._get_display_locale_sync)

    async def set_display_locale(self, locale: str) -> None:
        return await self._run(self._set_display_locale_sync, locale)

    # 同期の実装（_run が別スレッドで動かす）

    def _create_thread_sync(self, title: str, scope: Scope | None) -> Thread:
        now = _now_str()
        external_id = str(uuid4())
        self._conn.execute(
            "INSERT INTO threads (external_id, title, scope, created_at, updated_at) "
            "VALUES (?, ?, ?, ?, ?)",
            (external_id, title, _scope_to_json(scope), now, now),
        )
        self._conn.commit()
        return Thread(
            id=ThreadId(value=UUID(external_id)),
            title=title,
            scope=scope,
            started_at=_parse_dt(now),
            last_message_at=None,
            sequences=(),
        )

    def _get_thread_sync(self, external_id: UUID) -> Thread | None:
        thread_row = self._conn.execute(
            "SELECT id, external_id, title, scope, created_at, current_leaf_sequence_id "
            "FROM threads WHERE external_id = ?",
            (str(external_id),),
        ).fetchone()
        if thread_row is None:
            return None

        thread_internal_id = thread_row["id"]
        current_leaf_internal = thread_row["current_leaf_sequence_id"]

        if current_leaf_internal is None:
            return Thread(
                id=ThreadId(value=UUID(thread_row["external_id"])),
                title=thread_row["title"],
                scope=_json_to_scope(thread_row["scope"]),
                started_at=_parse_dt(thread_row["created_at"]),
                last_message_at=None,
                sequences=(),
                current_leaf_sequence_id=None,
            )

        # スレッド内の全 sequence を created_at, id 昇順で取得（兄弟順の安定基準）
        seq_rows = self._conn.execute(
            "SELECT id, external_id, parent_sequence_id, trace_steps "
            "FROM sequences WHERE thread_id = ? ORDER BY created_at ASC, id ASC",
            (thread_internal_id,),
        ).fetchall()
        seq_by_internal = {row["id"]: row for row in seq_rows}
        ext_by_internal = {row["id"]: UUID(row["external_id"]) for row in seq_rows}
        messages_by_seq = self._messages_by_sequence(thread_internal_id)

        last_message_at = max(
            (msg.sent_at for msgs in messages_by_seq.values() for msg in msgs), default=None
        )

        sibling_groups: dict[int | None, list[int]] = {}
        for row in seq_rows:
            sibling_groups.setdefault(row["parent_sequence_id"], []).append(row["id"])

        sequences: list[Sequence] = []
        for internal_id in _path_from_root(current_leaf_internal, seq_by_internal):
            group = sibling_groups[seq_by_internal[internal_id]["parent_sequence_id"]]
            sequences.append(
                replace(
                    _to_sequence(internal_id, seq_by_internal, messages_by_seq),
                    sibling_index=group.index(internal_id),
                    sibling_count=len(group),
                    sibling_ids=tuple(SequenceId(value=ext_by_internal[g]) for g in group),
                )
            )
        current_leaf_external = ext_by_internal.get(current_leaf_internal)

        return Thread(
            id=ThreadId(value=UUID(thread_row["external_id"])),
            title=thread_row["title"],
            scope=_json_to_scope(thread_row["scope"]),
            started_at=_parse_dt(thread_row["created_at"]),
            last_message_at=last_message_at,
            sequences=tuple(sequences),
            current_leaf_sequence_id=(
                SequenceId(value=current_leaf_external)
                if current_leaf_external is not None
                else None
            ),
        )

    def _get_ancestor_path_sync(
        self, thread_external_id: UUID, sequence_id: UUID
    ) -> tuple[Sequence, ...] | None:
        thread_row = self._conn.execute(
            "SELECT id FROM threads WHERE external_id = ?", (str(thread_external_id),)
        ).fetchone()
        if thread_row is None:
            return None
        thread_internal_id = thread_row["id"]

        seq_rows = self._conn.execute(
            "SELECT id, external_id, parent_sequence_id, trace_steps "
            "FROM sequences WHERE thread_id = ?",
            (thread_internal_id,),
        ).fetchall()
        seq_by_internal = {row["id"]: row for row in seq_rows}
        internal_by_ext = {UUID(row["external_id"]): row["id"] for row in seq_rows}

        start_internal = internal_by_ext.get(sequence_id)
        if start_internal is None:
            return None  # 存在しない / 別スレッド（存在隠蔽）

        messages_by_seq = self._messages_by_sequence(thread_internal_id)

        return tuple(
            _to_sequence(internal_id, seq_by_internal, messages_by_seq)
            for internal_id in _path_from_root(start_internal, seq_by_internal)
        )

    def _set_active_sequence_sync(self, thread_external_id: UUID, sequence_id: UUID) -> None:
        with self._conn:  # BEGIN / COMMIT / ROLLBACK
            thread_row = self._conn.execute(
                "SELECT id FROM threads WHERE external_id = ?",
                (str(thread_external_id),),
            ).fetchone()
            if thread_row is None:
                raise ThreadNotFoundError(ThreadId(value=thread_external_id))
            thread_internal_id = thread_row["id"]

            seq_rows = self._conn.execute(
                "SELECT id, external_id, parent_sequence_id, active_child_sequence_id "
                "FROM sequences WHERE thread_id = ?",
                (thread_internal_id,),
            ).fetchall()
            seq_by_internal = {row["id"]: row for row in seq_rows}
            internal_by_ext = {UUID(row["external_id"]): row["id"] for row in seq_rows}

            target_internal = internal_by_ext.get(sequence_id)
            if target_internal is None:
                # 存在しない / 当該スレッドのツリー外（所有権・所属検証＝存在隠蔽）
                raise ThreadNotFoundError(ThreadId(value=thread_external_id))

            now = _now_str()
            # 上向き: target→root の経路で、各親の active_child を経路上の子に更新する
            child = target_internal
            parent = seq_by_internal[child]["parent_sequence_id"]
            while parent is not None and parent in seq_by_internal:
                self._conn.execute(
                    "UPDATE sequences SET active_child_sequence_id = ?, updated_at = ? WHERE id = ?",
                    (child, now, parent),
                )
                child = parent
                parent = seq_by_internal[parent]["parent_sequence_id"]

            # 下向き: target から active_child を末端まで辿る（target 以下は上の更新で変わらない）
            leaf = _active_leaf(target_internal, seq_by_internal)

            self._conn.execute(
                "UPDATE threads SET current_leaf_sequence_id = ?, updated_at = ? WHERE id = ?",
                (leaf, now, thread_internal_id),
            )

    def _list_threads_sync(self, limit: int | None) -> tuple[ThreadSummary, ...]:
        query = """
            SELECT t.external_id, t.title, t.scope, t.created_at,
                   COUNT(m.id) AS message_count, MAX(m.sent_at) AS last_message_at
            FROM threads t
            LEFT JOIN sequences s ON s.thread_id = t.id
            LEFT JOIN messages m ON m.sequence_id = s.id
            GROUP BY t.id
            ORDER BY COALESCE(MAX(m.sent_at), t.created_at) DESC
        """
        params: tuple[int, ...] = ()
        if limit is not None:
            query += " LIMIT ?"
            params = (limit,)
        rows = self._conn.execute(query, params).fetchall()
        return tuple(
            ThreadSummary(
                external_id=UUID(row["external_id"]),
                title=row["title"],
                message_count=row["message_count"],
                last_message_at=_parse_dt(row["last_message_at"])
                if row["last_message_at"]
                else None,
                created_at=_parse_dt(row["created_at"]),
                scope=_json_to_scope(row["scope"]),
            )
            for row in rows
        )

    def _add_sequence_sync(
        self,
        thread_external_id: UUID,
        messages: tuple[Message, ...],
        trace: Trace | None,
        parent: ParentRef | None,
    ) -> Sequence:
        with self._conn:  # BEGIN / COMMIT / ROLLBACK
            thread_row = self._conn.execute(
                "SELECT id, current_leaf_sequence_id FROM threads WHERE external_id = ?",
                (str(thread_external_id),),
            ).fetchone()
            if thread_row is None:
                raise ThreadNotFoundError(ThreadId(value=thread_external_id))
            thread_internal_id = thread_row["id"]

            # 親がスレッドに属さない場合は存在隠蔽のため拒否する。
            parent_internal_id: int | None
            parent_external: UUID | None
            if isinstance(parent, SequenceParent):
                parent_row = self._conn.execute(
                    "SELECT id, external_id FROM sequences WHERE external_id = ? AND thread_id = ?",
                    (str(parent.sequence_id.value), thread_internal_id),
                ).fetchone()
                if parent_row is None:
                    raise ThreadNotFoundError(ThreadId(value=thread_external_id))
                parent_internal_id = parent_row["id"]
                parent_external = UUID(parent_row["external_id"])
            elif parent is None:
                parent_internal_id = thread_row["current_leaf_sequence_id"]
                parent_external = self._external_id_of_sequence(parent_internal_id)
            else:
                parent_internal_id = None
                parent_external = None

            # sequence 挿入（解決した親を parent_sequence_id に設定）
            seq_eid = str(uuid4())
            now = _now_str()
            self._conn.execute(
                "INSERT INTO sequences "
                "(external_id, thread_id, trace_steps, created_at, updated_at, parent_sequence_id) "
                "VALUES (?, ?, ?, ?, ?, ?)",
                (seq_eid, thread_internal_id, _trace_to_json(trace), now, now, parent_internal_id),
            )
            seq_row = self._conn.execute(
                "SELECT id FROM sequences WHERE external_id = ?", (seq_eid,)
            ).fetchone()
            if seq_row is None:
                raise ThreadCreationFailedError("sequence creation returned no result")
            seq_internal_id = seq_row["id"]

            # messages 挿入
            saved_messages = [self._insert_message(seq_internal_id, msg) for msg in messages]

            # 表示中の枝の末端（current_leaf）を新 sequence へ進める。
            last_at = saved_messages[-1].sent_at.isoformat() if saved_messages else None
            self._conn.execute(
                "UPDATE threads SET current_leaf_sequence_id = ?, updated_at = ? WHERE id = ?",
                (seq_internal_id, last_at if last_at is not None else now, thread_internal_id),
            )
            if parent_internal_id is not None:
                self._conn.execute(
                    "UPDATE sequences SET active_child_sequence_id = ?, updated_at = ? "
                    "WHERE id = ?",
                    (seq_internal_id, now, parent_internal_id),
                )

            # 兄弟は読み出しと同じ順で数える（再取得なしで切替 UI を出すため）
            sibling_rows = self._conn.execute(
                "SELECT id, external_id FROM sequences "
                "WHERE thread_id = ? AND parent_sequence_id IS ? "
                "ORDER BY created_at ASC, id ASC",
                (thread_internal_id, parent_internal_id),
            ).fetchall()
            sibling_ids = tuple(SequenceId(value=UUID(row["external_id"])) for row in sibling_rows)
            sibling_index = [row["id"] for row in sibling_rows].index(seq_internal_id)

        return Sequence(
            id=SequenceId(value=UUID(seq_eid)),
            type=SequenceType.LEARNER_QUESTION,
            messages=tuple(saved_messages),
            trace=trace,
            parent_sequence_id=SequenceId(value=parent_external)
            if parent_external is not None
            else None,
            sibling_index=sibling_index,
            sibling_count=len(sibling_ids),
            sibling_ids=sibling_ids,
        )

    def _insert_message(self, sequence_internal_id: int, message: Message) -> Message:
        # UUID(int=0) はマジック値 → 新規採番（Protocol 互換）
        external_id = uuid4() if message.id.value == UUID(int=0) else message.id.value
        cursor = self._conn.execute(
            "INSERT INTO messages "
            "(external_id, sequence_id, role, content, citations, msg_references, sent_at) "
            "VALUES (?, ?, ?, ?, ?, ?, ?)",
            (
                str(external_id),
                sequence_internal_id,
                message.role.value,
                message.content,
                _citations_to_json(message.citations),
                _references_to_json(message.references),
                message.sent_at.isoformat(),
            ),
        )
        if isinstance(focus := message.focus, MaterialRegion):
            box = focus.box
            self._conn.execute(
                "INSERT INTO message_region_focus "
                "(message_id, material_id, page_number, box_left, box_top, width, height) "
                "VALUES (?, ?, ?, ?, ?, ?, ?)",
                (
                    cursor.lastrowid,
                    str(focus.material_id),
                    focus.page_number,
                    box.left,
                    box.top,
                    box.width,
                    box.height,
                ),
            )
        elif isinstance(focus, MaterialPage):
            self._conn.execute(
                "INSERT INTO message_page_focus (message_id, material_id, page_number) VALUES (?, ?, ?)",
                (cursor.lastrowid, str(focus.material_id), focus.page_number),
            )
        elif isinstance(focus, MaterialPassage):
            self._conn.execute(
                "INSERT INTO message_focus (message_id, material_id, page_number, text) "
                "VALUES (?, ?, ?, ?)",
                (cursor.lastrowid, str(focus.material_id), focus.page_number, focus.text),
            )
        elif focus is not None:
            assert_never(focus)
        return replace(message, id=MessageId(value=external_id))

    def _add_answer_sync(
        self, thread_external_id: UUID, sequence_id: UUID, answer: Message, trace: Trace | None
    ) -> None:
        with self._conn:  # BEGIN / COMMIT / ROLLBACK
            sequence_internal_id, thread_internal_id = self._find_sequence(
                thread_external_id, sequence_id
            )
            self._insert_message(sequence_internal_id, answer)
            self._update_trace(sequence_internal_id, trace)
            self._conn.execute(
                "UPDATE threads SET updated_at = ? WHERE id = ?",
                (answer.sent_at.isoformat(), thread_internal_id),
            )

    def _save_trace_sync(
        self, thread_external_id: UUID, sequence_id: UUID, trace: Trace | None
    ) -> None:
        with self._conn:  # BEGIN / COMMIT / ROLLBACK
            sequence_internal_id, _ = self._find_sequence(thread_external_id, sequence_id)
            self._update_trace(sequence_internal_id, trace)

    def _find_sequence(self, thread_external_id: UUID, sequence_id: UUID) -> tuple[int, int]:
        """sequence とそのスレッドの内部 id を返す"""
        row = self._conn.execute(
            "SELECT s.id, s.thread_id FROM sequences s JOIN threads t ON s.thread_id = t.id "
            "WHERE s.external_id = ? AND t.external_id = ?",
            (str(sequence_id), str(thread_external_id)),
        ).fetchone()
        if row is None:
            raise ThreadNotFoundError(ThreadId(value=thread_external_id))
        return row["id"], row["thread_id"]

    def _update_trace(self, sequence_internal_id: int, trace: Trace | None) -> None:
        self._conn.execute(
            "UPDATE sequences SET trace_steps = ?, updated_at = ? WHERE id = ?",
            (_trace_to_json(trace), _now_str(), sequence_internal_id),
        )

    def _external_id_of_sequence(self, internal_id: int | None) -> UUID | None:
        if internal_id is None:
            return None
        row = self._conn.execute(
            "SELECT external_id FROM sequences WHERE id = ?", (internal_id,)
        ).fetchone()
        return UUID(row["external_id"]) if row is not None else None

    def _messages_by_sequence(self, thread_internal_id: int) -> dict[int, list[Message]]:
        """スレッド内の全メッセージを sequence 内部 id ごとに sent_at 昇順で束ねる。"""
        rows = self._conn.execute(
            """
            SELECT m.sequence_id AS seq_id, m.external_id, m.role, m.content,
                   m.citations, m.msg_references, m.sent_at, m.feedback_type,
                   g.message_id AS page_focus_id,
                   coalesce(f.material_id, r.material_id, g.material_id) AS material_id,
                   coalesce(f.page_number, r.page_number, g.page_number) AS page_number,
                   f.text, r.box_left, r.box_top, r.width, r.height, p.text AS passage_question
            FROM messages m
            LEFT JOIN passage_questions p ON p.message_id = m.id
            LEFT JOIN message_focus f ON f.message_id = m.id
            LEFT JOIN message_region_focus r ON r.message_id = m.id
            LEFT JOIN message_page_focus g ON g.message_id = m.id
            JOIN sequences s ON m.sequence_id = s.id
            WHERE s.thread_id = ?
            ORDER BY m.sent_at ASC
            """,
            (thread_internal_id,),
        ).fetchall()
        result: dict[int, list[Message]] = {}
        for row in rows:
            msg_uuid = UUID(row["external_id"])
            fb_raw = row["feedback_type"]
            msg = Message(
                id=MessageId(value=msg_uuid),
                role=MessageRole(row["role"]),
                content=row["content"],
                sent_at=_parse_dt(row["sent_at"]),
                passage_question=row["passage_question"],
                focus=_message_focus(row),
                references=_json_to_references(row["msg_references"]),
                citations=_json_to_citations(row["citations"], msg_uuid),
                feedback=MessageFeedbackType(fb_raw) if fb_raw else None,
            )
            result.setdefault(row["seq_id"], []).append(msg)
        return result

    def _update_thread_sync(
        self,
        external_id: UUID,
        scope: Scope | None,
        update_scope: bool,
        title: str | None,
    ) -> None:
        assignments: list[str] = []
        values: list[str | None] = []
        if update_scope:
            assignments.append("scope = ?")
            values.append(_scope_to_json(scope))
        if title is not None:
            assignments.append("title = ?")
            values.append(title)
        assignments.append("updated_at = ?")
        values.extend((_now_str(), str(external_id)))
        cursor = self._conn.execute(
            f"UPDATE threads SET {', '.join(assignments)} WHERE external_id = ?",
            values,
        )
        self._conn.commit()
        if cursor.rowcount == 0:
            raise ThreadNotFoundError(ThreadId(value=external_id))

    def _get_message_sync(self, message_external_id: UUID) -> Message | None:
        row = self._conn.execute(
            "SELECT external_id, role, content, sent_at, feedback_type "
            "FROM messages WHERE external_id = ?",
            (str(message_external_id),),
        ).fetchone()
        if row is None:
            return None
        fb_raw = row["feedback_type"]
        return Message(
            id=MessageId(value=UUID(row["external_id"])),
            role=MessageRole(row["role"]),
            content=row["content"],
            sent_at=_parse_dt(row["sent_at"]),
            feedback=MessageFeedbackType(fb_raw) if fb_raw else None,
        )

    def _save_message_sync(self, message: Message) -> None:
        cursor = self._conn.execute(
            "UPDATE messages SET feedback_type = ? WHERE external_id = ?",
            (
                message.feedback.value if message.feedback is not None else None,
                str(message.id.value),
            ),
        )
        self._conn.commit()
        if cursor.rowcount == 0:
            raise MessageNotFoundError(message.id)

    def _get_display_locale_sync(self) -> str:
        row = self._conn.execute("SELECT display_locale FROM user_settings WHERE id = 1").fetchone()
        return row["display_locale"] if row else "ja"

    def _set_display_locale_sync(self, locale: str) -> None:
        self._conn.execute(
            "UPDATE user_settings SET display_locale = ?, updated_at = ? WHERE id = 1",
            (locale, _now_str()),
        )
        self._conn.commit()
