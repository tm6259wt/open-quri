"""チャットストリームイベント型定義

ChatUseCase が yield する、プレゼンテーション（SSE）へのマッピング元となるイベント。
ChatEngineEvent（エンジン層の生イベント）を use-case が解釈し、スレッド確定
（ThreadConfirmed）や完了（StreamCompleted）を加えた UI 向けの粒度に再構成したもの。

契約（py_models）には依存しない。SSE 契約へのマッピングは別パッケージの
quri_chat_presentation_adapters.sse_chat_serializer が担う（core を契約非依存に保つため）。
"""

from dataclasses import dataclass
from enum import StrEnum
from typing import Any

from quri_chat_core.domain.value_objects.message_focus import MaterialPage
from quri_chat_core.domain.value_objects.message_id import MessageId
from quri_chat_core.domain.value_objects.sequence_id import SequenceId
from quri_chat_core.domain.value_objects.source_document import SourceDocument
from quri_chat_core.domain.value_objects.thread_id import ThreadId

__all__ = [
    "ChatEvent",
    "ChatGPTPlanLimitExceededError",
    "FigureDrawingEvent",
    "ReasoningDeltaEvent",
    "ReasoningEndEvent",
    "ReasoningStartEvent",
    "StreamCompleted",
    "StreamStopReason",
    "TextDeltaEvent",
    "ThreadConfirmed",
    "ToolInputAvailableEvent",
    "ToolInputStartEvent",
    "ToolOutputAvailableEvent",
]


class StreamStopReason(StrEnum):
    """StreamCompleted の終了理由

    ``completed`` は通常完了（最終応答が完成した場合を含む）。それ以外は、既に
    生成済みの内容を保持したまま呼び出し元の都合でターンを終えたことを表す。
    SSE 契約 `StreamErrorCode` へは presentation adapter がマッピングする
    （core は契約に依存しないため、ここでは文字列値を一致させるだけに留める）。
    """

    completed = "completed"
    weekly_usage_limit_exceeded = "weekly_usage_limit_exceeded"


@dataclass(frozen=True)
class ThreadConfirmed:
    """スレッド確定イベント"""

    thread_id: ThreadId


@dataclass(frozen=True)
class TextDeltaEvent:
    """テキスト差分イベント"""

    content: str


@dataclass(frozen=True)
class FigureDrawingEvent:
    """図を書き始めてから見直し終えるまでの間かどうか。SSE の data-figure になり、保存する本文には入れない"""

    drawing: bool


@dataclass(frozen=True)
class ReasoningStartEvent:
    """推論開始イベント"""

    id: str


@dataclass(frozen=True)
class ReasoningDeltaEvent:
    """推論本文イベント

    永続化する ``ThoughtStep`` と同じ本文をクライアントへも運ぶ。これが無いと、
    送信直後は思考が表示されず、スレッド再取得後にだけ現れる不一致になる。
    """

    id: str
    delta: str


@dataclass(frozen=True)
class ReasoningEndEvent:
    """推論終了イベント"""

    id: str


@dataclass(frozen=True)
class ToolInputStartEvent:
    """ツール呼び出し開始イベント"""

    tool_call_id: str
    tool_name: str


@dataclass(frozen=True)
class ToolInputAvailableEvent:
    """ツール入力確定イベント"""

    tool_call_id: str
    tool_name: str
    input: dict[str, Any]


@dataclass(frozen=True)
class ToolOutputAvailableEvent:
    """ツール実行完了イベント"""

    tool_call_id: str
    output: dict[str, Any]


@dataclass(frozen=True)
class StreamCompleted:
    """永続化に成功したストリームの完了イベント。

    ``sibling_sequence_ids`` は作成した ``sequence_id`` 自身を必ず含み、
    SSE ``data-sequence`` の位置・件数を確定できる状態で渡す。
    """

    message_id: MessageId
    sequence_id: SequenceId
    citations: tuple[SourceDocument, ...]
    sibling_sequence_ids: tuple[SequenceId, ...]
    parent_sequence_id: SequenceId | None = None
    stop_reason: StreamStopReason = StreamStopReason.completed
    focus: MaterialPage | None = None


class PersistenceResultUnconfirmedError(RuntimeError):
    """永続化成功後に完了metadataを確定できなかったことを表す。"""


class ChatGPTPlanLimitExceededError(RuntimeError):
    """利用者自身の ChatGPT のプランで答えていて、その利用上限に達したことを表す。"""


type ChatEvent = (
    ThreadConfirmed
    | TextDeltaEvent
    | FigureDrawingEvent
    | ReasoningStartEvent
    | ReasoningDeltaEvent
    | ReasoningEndEvent
    | ToolInputStartEvent
    | ToolInputAvailableEvent
    | ToolOutputAvailableEvent
    | StreamCompleted
)
