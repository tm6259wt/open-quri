"""ChatEngine Protocol - LLMストリーミング応答のアプリケーション層抽象インターフェース

pipeline orchestration を担うエンジン系 Protocol はアプリケーション層に置く。
UseCase と異質な抽象のため application/ 直下にフラットに配置する。
"""

from collections.abc import AsyncIterator
from typing import Protocol

from quri_chat_core.domain.entities.message import Message
from quri_chat_core.domain.value_objects.passage_view import PassageView
from quri_chat_core.domain.value_objects.resolved_scope import ResolvedScope

from .chat_engine_event import ChatEngineEvent


class ChatEngine(Protocol):
    """LLMチャットエンジンのProtocol

    LLM実装（Pydantic AI、LangChain等）の実装詳細を隠蔽し、
    アプリケーション層からは抽象的なストリーミングインターフェースとして扱う。
    """

    def stream_response(
        self,
        message: str,
        history: tuple[Message, ...],
        resolved_scope: ResolvedScope | None = None,
        passage: PassageView | None = None,
    ) -> AsyncIterator[ChatEngineEvent]:
        """LLMからのストリーミング回答を生成する

        Args:
            message: ユーザーからの新しいメッセージ
            history: 過去のメッセージ履歴（古い順）
            resolved_scope: 解決済みスコープ情報（コース名・講義名・slug）
            passage: 学習者が選んだ文とその前後のページ

        Yields:
            ChatEngineEvent（TextDelta / SourceDocument / ReasoningStarted /
            ReasoningCompleted / ToolCallStarted / ToolInputAvailable /
            ToolOutputAvailable / TokenUsage）を逐次yield。TokenUsage は
            ストリーム完了時に1回だけ yield される
        """
        ...
