"""質問を保存し、回答を作りながら配信し、保存する"""

from collections.abc import AsyncIterator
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
from quri_chat_core.domain.entities.message import Message
from quri_chat_core.domain.entities.sequence import Sequence
from quri_chat_core.domain.entities.thread import Thread
from quri_chat_core.domain.errors import ThreadNotFoundError
from quri_chat_core.domain.thread_repository import ThreadRepository
from quri_chat_core.domain.value_objects.context_reference import ContextReference
from quri_chat_core.domain.value_objects.message_id import MessageId
from quri_chat_core.domain.value_objects.message_role import MessageRole
from quri_chat_core.domain.value_objects.parent_ref import (
    ParentRef,
    RootParent,
    SequenceParent,
)
from quri_chat_core.domain.value_objects.resolved_scope import ResolvedScope
from quri_chat_core.domain.value_objects.scope import Scope
from quri_chat_core.domain.value_objects.thread_id import ThreadId
from quri_chat_core.domain.value_objects.user_id import UserId


@dataclass(frozen=True)
class ChatInput:
    """チャット入力データ

    parent は、新しいバージョンをどの親の下に付けるか。None は表示中の枝の末端に続ける通常の送信、
    SequenceParent はその親から root までを文脈にした第二階層以降の編集、RootParent は文脈なしの第一階層の編集。
    """

    user_sub: UserId
    thread_id: ThreadId | None
    message: str
    resolved_scope: ResolvedScope | None = None
    references: tuple[ContextReference, ...] = ()
    parent: ParentRef | None = None


class ScopeResolver(Protocol):
    """講座・講義の slug を、名前に解決する"""

    async def resolve_scope(self, scope: Scope | None) -> ResolvedScope | None:
        """スコープを解決する

        Raises:
            ScopeResolutionError: 講座・講義が存在しない場合
        """
        ...


class ChatRepository(ThreadRepository, Protocol):
    """答え終える前の sequence も保存できるスレッドリポジトリ"""

    async def save_sequence(self, thread_external_id: ThreadId, sequence: Sequence) -> None:
        """作成済みの sequence に付いた回答とトレースを保存する

        書くのは回答とトレースだけで、保存済みの回答の評価や、表示中の枝は変えない。

        Raises:
            ThreadNotFoundError: sequence が存在しないか、当該スレッドに属さない場合
        """
        ...


class ChatUseCase:
    """LLM チャットストリーミングユースケース

    1 台の PC を使う 1 人の会話だけを扱うため、利用者ごとの認可はしない。
    """

    def __init__(
        self,
        repository: ChatRepository,
        engine: ChatEngine,
        scope_resolver: ScopeResolver,
    ):
        self._repository = repository
        self._engine = engine
        self._scope_resolver = scope_resolver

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
        # 1. スレッド取得または新規作成
        thread: Thread
        if input_data.thread_id is None:
            title = self._generate_title(input_data.message)
            scope = input_data.resolved_scope.to_scope() if input_data.resolved_scope else None
            thread = await self._repository.create_thread(
                user_sub=input_data.user_sub,
                title=title,
                scope=scope,
            )
            history: tuple[Message, ...] = ()
        else:
            found = await self._repository.get_thread_by_external_id(
                input_data.thread_id, user_sub=input_data.user_sub
            )
            if found is None:
                raise ThreadNotFoundError(input_data.thread_id)
            thread = found
            history = await self._build_history(thread, input_data)

        # 2. 質問を保存（SQLite は gen_random_uuid 非対応のため ID は事前採番）
        user_message = Message(
            id=MessageId(value=uuid4()),
            role=MessageRole.USER,
            content=input_data.message,
            sent_at=datetime.now(UTC),
            references=input_data.references,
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
            engine_events = self._engine.stream_response(
                input_data.message, history, resolved_scope=input_data.resolved_scope
            )
            async for event in self._save_finished_tools(
                reducer, engine_events, thread.id, sequence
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
            await self._repository.save_sequence(
                thread.id, sequence.with_trace(reducer.build_trace()).complete(assistant_message)
            )
        except Exception:
            # 編集に失敗すると画面は編集前の枝へ戻る。次の質問を同じ枝につなぐため、保存側も戻す
            if input_data.parent is not None and thread.current_leaf_sequence_id is not None:
                await self._repository.set_active_sequence(
                    thread.id, thread.current_leaf_sequence_id, input_data.user_sub
                )
            raise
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
        sequence: Sequence,
    ) -> AsyncIterator[ChatEvent]:
        """応答を再構成しながら、ツールが終わるたびにそれまでの記録を保存する"""
        async for event in reducer.reduce(engine_events):
            if isinstance(event, ToolOutputAvailableEvent):
                await self._repository.save_sequence(
                    thread_id, sequence.with_trace(reducer.build_finished_trace())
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
        """sequence 列の全メッセージを sent_at 昇順で1本の履歴に平坦化する"""
        messages: list[Message] = []
        for sequence in sequences:
            messages.extend(sequence.messages)
        return tuple(sorted(messages, key=lambda m: m.sent_at))
