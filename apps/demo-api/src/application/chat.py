"""ChatUseCase - LLM チャットストリーミングユースケース"""

import asyncio
import logging
import time
from collections.abc import AsyncIterator
from contextlib import nullcontext
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Protocol
from uuid import uuid4

from quri_chat_core.application.chat_engine import ChatEngine
from quri_chat_core.application.chat_engine_event import ChatEngineEvent
from quri_chat_core.application.chat_stream_event import (
    ChatEvent,
    PersistenceResultUnconfirmedError,
    StreamCompleted,
    ThreadConfirmed,
    ToolOutputAvailableEvent,
)
from quri_chat_core.application.chat_stream_reducer import ChatStreamReducer
from quri_chat_core.application.page_question_sorter import (
    PageQuestionSorter,
    PageSortResult,
    PageSortTrace,
)
from quri_chat_core.domain.entities.message import Message
from quri_chat_core.domain.entities.sequence import Sequence
from quri_chat_core.domain.entities.thread import Thread
from quri_chat_core.domain.errors import ThreadNotFoundError
from quri_chat_core.domain.thread_repository import ThreadRepository
from quri_chat_core.domain.trace.trace import Trace
from quri_chat_core.domain.value_objects.context_reference import ContextReference
from quri_chat_core.domain.value_objects.focus_view import FocusView, PageView, focus_of
from quri_chat_core.domain.value_objects.message_focus import MaterialPassage
from quri_chat_core.domain.value_objects.message_id import MessageId
from quri_chat_core.domain.value_objects.message_role import MessageRole
from quri_chat_core.domain.value_objects.parent_ref import (
    ParentRef,
    RootParent,
    SequenceParent,
)
from quri_chat_core.domain.value_objects.resolved_scope import ResolvedScope
from quri_chat_core.domain.value_objects.scope import Scope
from quri_chat_core.domain.value_objects.sequence_id import SequenceId
from quri_chat_core.domain.value_objects.thread_id import ThreadId
from quri_chat_core.domain.value_objects.user_id import UserId

from src.application.answering import Answering
from src.application.catalog import ScopeResolver

logger = logging.getLogger(__name__)

# 手元のモデルで 1 秒ほどかかり、途中でやめた仕事の絵を読み終えるまで待たされることもある（最大 13 秒）。時間切れの道は 1 分以上かかる
_SORT_TIMEOUT_S = 30


@dataclass(frozen=True)
class OpenPage:
    """選択がないときだけ使う、質問の対象の候補。"""

    view: PageView


@dataclass(frozen=True)
class ChatInput:
    """チャット入力データ"""

    user_sub: UserId
    thread_id: ThreadId | None
    message: str
    resolved_scope: ResolvedScope | None = None
    references: tuple[ContextReference, ...] = ()
    # メッセージ編集時に、新バージョンをどの親の下に付けるか（編集対象の親）。
    # None=アクティブパス末端を親とする通常送信。SequenceParent はその親→root を文脈に
    # 再生成（第二階層以降の編集）、RootParent は文脈なしで第一階層に作成（第一階層の編集）。
    parent: ParentRef | None = None
    focus_view: FocusView | OpenPage | None = None


class TraceRecorder(Protocol):
    """回答までの流れの記録（トレース）を、保存した会話の ID と結びつけて書き出す

    記録そのものはエンジンが答え終えたときに受け取る。begin から complete までが 1 回の質問。
    """

    def begin(self) -> None:
        """この質問の記録を受け取る準備をする"""
        ...

    def complete(
        self,
        *,
        thread_id: ThreadId,
        sequence_id: SequenceId,
        page_sort: PageSortTrace | None = None,
    ) -> None:
        """受け取った記録に、保存した会話の ID を足して書き出す"""
        ...


class ChatRepository(ThreadRepository, Protocol):
    """質問を先に保存し、答え終えてから回答を足せるスレッドリポジトリ"""

    async def add_answer(
        self,
        thread_external_id: ThreadId,
        sequence_id: SequenceId,
        answer: Message,
        trace: Trace | None,
    ) -> None:
        """質問だけで作った sequence に、回答とトレースを足す

        Raises:
            ThreadNotFoundError: sequence が存在しないか、当該スレッドに属さない場合
        """
        ...

    async def save_trace(
        self, thread_external_id: ThreadId, sequence_id: SequenceId, trace: Trace | None
    ) -> None:
        """sequence のトレースを置き換える

        Raises:
            ThreadNotFoundError: sequence が存在しないか、当該スレッドに属さない場合
        """
        ...


class ChatUseCase:
    """LLM チャットストリーミングユースケース（認可チェック・宿題検出なし）

    matsuolab/quri の ChatUseCase からの簡略移植。
    削除したもの: user_sub 認可、homework_detector、course membership enforcement。
    TODO: マルチユーザー対応復帰時に認可チェーンを再実装する。
    """

    def __init__(
        self,
        repository: ChatRepository,
        engine: ChatEngine,
        scope_resolver: ScopeResolver,
        trace_recorder: TraceRecorder | None = None,
        page_sorter: PageQuestionSorter | None = None,
        answering: Answering | None = None,
    ):
        """
        Args:
            trace_recorder: 質問ごとに回答までの流れを書き出すときに渡す（QURI_TRACE=1）
        """
        self._repository = repository
        self._engine = engine
        self._scope_resolver = scope_resolver
        self._trace_recorder = trace_recorder
        self._page_sorter = page_sorter
        self._answering = answering

    async def resolve_scope(self, scope: Scope | None) -> ResolvedScope | None:
        """スコープ slug を人間が読める名前に解決する"""
        return await self._scope_resolver.resolve_scope(scope)

    async def execute(
        self,
        input_data: ChatInput,
        *,
        assistant_message_id: MessageId,
    ) -> AsyncIterator[ChatEvent]:
        """チャットストリーミングを実行する。

        イベント順序は ThreadConfirmed → delta* → StreamCompleted。
        質問は回答を作り始める前に、ツールの記録はツールが終わるたびに、回答は作り終えたあとに
        保存する。回答の途中でアプリが終了しても（後始末の動かない強制終了でも）質問が残り、
        ツールが作った教材を会話から開けるようにするため。

        Args:
            input_data: チャット入力データ（resolved_scopeを含む）
            assistant_message_id: SSE start.messageIdからDBまで貫通させるassistant UUID

        Yields:
            ChatEvent: ThreadConfirmed → delta* → StreamCompleted

        Raises:
            ThreadNotFoundError: thread_idが存在しない、または``SequenceParent``の親が
                不在・別スレッドの場合。HTTP 404はpresentationの事前検証が返し、
                ここは非HTTP呼び出し元への防御となる。
        """
        with self._answering.hold() if self._answering else nullcontext():
            async for event in self._answer(input_data, assistant_message_id):
                yield event

    async def _answer(
        self, input_data: ChatInput, assistant_message_id: MessageId
    ) -> AsyncIterator[ChatEvent]:
        thread = None
        history: tuple[Message, ...] = ()
        if input_data.thread_id is not None:
            thread = await self._repository.get_thread_by_external_id(
                input_data.thread_id, user_sub=input_data.user_sub
            )
            if thread is None:
                raise ThreadNotFoundError(input_data.thread_id)
            history = await self._build_history(thread, input_data)

        focus_view = input_data.focus_view
        page_sort = None
        attached_page = None
        if isinstance(focus_view, OpenPage):
            view = focus_view.view
            focus_view = None
            if self._page_sorter is not None:
                page_sort = await _sort_page(self._page_sorter, view, input_data.message, history)
                if page_sort.result.outcome == "page":
                    focus_view = view
                    attached_page = view.page
        focus = focus_of(focus_view) if focus_view else None
        if thread is None:
            subject = (
                " ".join(focus.text.split())
                if isinstance(focus, MaterialPassage)
                else input_data.message
            )
            title = self._generate_title(f"p.{focus.page_number} {subject}" if focus else subject)
            scope = input_data.resolved_scope.to_scope() if input_data.resolved_scope else None
            thread = await self._repository.create_thread(
                user_sub=input_data.user_sub,
                title=title,
                scope=scope,
            )

        # 2. 質問を保存（SQLite は gen_random_uuid 非対応のため ID は事前採番）
        user_message = Message(
            id=MessageId(value=uuid4()),
            role=MessageRole.USER,
            content=input_data.message,
            sent_at=datetime.now(UTC),
            references=input_data.references,
            focus=focus,
        )
        sequence = await self._repository.add_sequence_with_messages(
            thread_external_id=thread.id,
            messages=(user_message,),
            parent=input_data.parent,
        )

        # 3. ThreadConfirmed イベントを先行配信
        yield ThreadConfirmed(thread_id=thread.id)

        reducer = ChatStreamReducer()
        try:
            # 4. LLM ストリーミング応答を ChatEvent へ再構成しつつ集約（chat-core の共有 reducer）
            if self._trace_recorder is not None:
                self._trace_recorder.begin()
            engine_events = self._engine.stream_response(
                input_data.message,
                history,
                resolved_scope=input_data.resolved_scope,
                # focus_view を受け取らないエンジン（テストの代役など）も動くように、あるときだけ渡す
                **({"focus_view": focus_view} if focus_view else {}),
            )
            async for event in self._save_finished_tools(
                reducer, engine_events, thread.id, sequence.id
            ):
                yield event

            # 5. ストリーミング完了後に回答を保存
            assistant_message = Message(
                id=assistant_message_id,
                role=MessageRole.ASSISTANT,
                content=reducer.full_response,
                sent_at=datetime.now(UTC),
                citations=reducer.citations,
            )
            await self._repository.add_answer(
                thread.id, sequence.id, assistant_message, reducer.build_trace()
            )
        except Exception:
            # 編集に失敗すると画面は編集前の枝へ戻る。次の質問を同じ枝につなぐため、保存側も戻す
            if input_data.parent is not None and thread.current_leaf_sequence_id is not None:
                await self._repository.set_active_sequence(
                    thread.id, thread.current_leaf_sequence_id, input_data.user_sub
                )
            raise
        if self._trace_recorder is not None:
            self._trace_recorder.complete(
                thread_id=thread.id, sequence_id=sequence.id, page_sort=page_sort
            )
        try:
            if sequence.sibling_ids is None:
                raise ValueError("Saved sequence is missing sibling metadata")

            # 6. 完了イベント（取り直さずに編集・バージョン切替できるよう、分岐メタデータを載せる）
            completed = StreamCompleted(
                message_id=assistant_message.id,
                sequence_id=sequence.id,
                citations=reducer.citations,
                parent_sequence_id=sequence.parent_sequence_id,
                sibling_sequence_ids=sequence.sibling_ids,
                focus=attached_page,
            )
        except Exception as exc:
            raise PersistenceResultUnconfirmedError(
                "Saved chat sequence could not be represented as a completion event"
            ) from exc
        yield completed

    async def _save_finished_tools(
        self,
        reducer: ChatStreamReducer,
        engine_events: AsyncIterator[ChatEngineEvent],
        thread_id: ThreadId,
        sequence_id: SequenceId,
    ) -> AsyncIterator[ChatEvent]:
        """応答を再構成しながら、ツールが終わるたびにそれまでの記録を保存する"""
        async for event in reducer.reduce(engine_events):
            if isinstance(event, ToolOutputAvailableEvent):
                await self._repository.save_trace(
                    thread_id, sequence_id, reducer.build_finished_trace()
                )
            yield event

    def _generate_title(self, message: str, max_length: int = 50) -> str:
        """メッセージからスレッドタイトルを生成する"""
        if len(message) <= max_length:
            return message
        return message[:max_length] + "..."

    async def _build_history(self, thread: Thread, input_data: ChatInput) -> tuple[Message, ...]:
        """今回の応答生成に使う履歴を組み立てる。

        通常送信は表示中のアクティブパス。編集（parent 指定）は「編集対象の親→root」で組む。
        アクティブパスで組むと、編集で置き換えるはずの往復まで文脈に含めてしまう。
        """
        if isinstance(input_data.parent, SequenceParent):
            ancestors = await self._repository.get_ancestor_path(
                thread.id, input_data.parent.sequence_id, input_data.user_sub
            )
            if ancestors is None:
                raise ThreadNotFoundError(thread.id)
            return self._extract_history_from_sequences(ancestors)
        if isinstance(input_data.parent, RootParent):
            return ()
        return self._extract_history_from_sequences(thread.sequences)

    def _extract_history_from_sequences(
        self, sequences: tuple[Sequence, ...]
    ) -> tuple[Message, ...]:
        """回答の完了順が入れ替わっても、質問と回答を組にしてパス順に並べる。"""
        return tuple(message for sequence in sequences for message in sequence.messages)


async def _sort_page(
    sorter: PageQuestionSorter, view: PageView, message: str, history: tuple[Message, ...]
) -> PageSortTrace:
    started = time.monotonic()
    try:
        async with asyncio.timeout(_SORT_TIMEOUT_S):
            result = await sorter.sort(view, message, history)
    except Exception as exc:
        # 失敗しても回答は続ける。例外の本文にはページの文字が入りうるので、種類だけを残す
        logger.warning("表示中のページの話かを見分けられませんでした: %s", type(exc).__name__)
        result = PageSortResult("failed")
    return PageSortTrace(view.page, result, time.monotonic() - started)
