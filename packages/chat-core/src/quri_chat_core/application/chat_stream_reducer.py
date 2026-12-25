"""ChatStreamReducer - ChatEngineEvent → ChatEvent の再構成と永続化アーティファクトの集約

ChatEngine が yield する生イベント（ChatEngineEvent）を、UI 向けの ChatEvent へ
リアルタイム変換しつつ、ストリーミング完了後に必要なアーティファクト
（永続化用の応答テキスト・citations・Trace、呼び出し側のレート制限・コスト集計用の
トークン使用量）を集約する純粋な reducer。

infra 非依存・契約非依存（py_models を知らない）。learning-app に接続する複数サーバが
同一の再構成ロジックを重複実装してドリフトするのを防ぐため chat-core に集約する。

スレッド確定（ThreadConfirmed）や完了（StreamCompleted）は永続化トランザクションの
文脈に依存するため本 reducer には含めない。呼び出し側（各 app の use-case）が
`reduce()` の前後で yield する:

    yield ThreadConfirmed(...)
    async for event in reducer.reduce(engine.stream_response(...)):
        yield event
    # reducer.full_response / .citations / .build_trace() で永続化、.usage でトークン集計
    yield StreamCompleted(...)
"""

import dataclasses
import logging
from collections.abc import AsyncIterator
from uuid import uuid4

from quri_chat_core.application.chat_engine_event import (
    ChatEngineEvent,
    FigureDrawing,
    ReasoningCompleted,
    ReasoningStarted,
    TextDelta,
    TokenUsage,
    ToolCallStarted,
    ToolInputAvailable,
    ToolOutputAvailable,
)
from quri_chat_core.application.chat_stream_event import (
    ChatEvent,
    FigureDrawingEvent,
    ReasoningDeltaEvent,
    ReasoningEndEvent,
    ReasoningStartEvent,
    TextDeltaEvent,
    ToolInputAvailableEvent,
    ToolInputStartEvent,
    ToolOutputAvailableEvent,
)
from quri_chat_core.domain.trace.trace import Trace
from quri_chat_core.domain.trace.trace_id import TraceId
from quri_chat_core.domain.trace.trace_step import ThoughtStep, ToolCallStep
from quri_chat_core.domain.trace.trace_step import TraceStep as DomainTraceStep
from quri_chat_core.domain.trace.trace_step_id import TraceStepId
from quri_chat_core.domain.value_objects.source_document import SourceDocument

logger = logging.getLogger(__name__)

__all__ = ["ChatStreamReducer"]


class ChatStreamReducer:
    """ChatEngineEvent ストリームを ChatEvent へ再構成し、永続化用に集約する。

    1 ストリームにつき 1 インスタンス。`reduce()` を消費し終えたあとに
    `full_response` / `citations` / `build_trace()` で集約結果を取り出す。
    """

    def __init__(self) -> None:
        self._full_response = ""
        self._citations: list[SourceDocument] = []
        self._trace_steps: list[DomainTraceStep] = []
        self._tool_step_index: dict[str, int] = {}
        self._finished_tool_call_ids: set[str] = set()
        self._usage: TokenUsage | None = None

    async def reduce(self, events: AsyncIterator[ChatEngineEvent]) -> AsyncIterator[ChatEvent]:
        """エンジンイベントを UI 向け ChatEvent へ変換しつつ集約する。

        Yields:
            ChatEvent: TextDeltaEvent / ReasoningStart/Delta/End / ToolInput*・ToolOutput*。
            citations（SourceDocument）は集約のみで yield しない。
        """
        async for event in events:
            match event:
                case TextDelta(content=delta):
                    self._full_response += delta
                    yield TextDeltaEvent(content=delta)
                case FigureDrawing(drawing=drawing):
                    yield FigureDrawingEvent(drawing=drawing)
                case SourceDocument() as src_doc:
                    self._citations.append(src_doc)
                case TokenUsage() as usage:
                    self._usage = usage
                case ReasoningStarted(id=reasoning_id):
                    yield ReasoningStartEvent(id=reasoning_id)
                case ReasoningCompleted(id=reasoning_id, content=content):
                    if content:
                        self._trace_steps.append(
                            ThoughtStep(id=TraceStepId(value=uuid4()), content=content)
                        )
                        # 永続化と同じ本文を配信する。エンジンは推論終了時に本文を
                        # まとめて渡すため delta は 1 件になる。
                        yield ReasoningDeltaEvent(id=reasoning_id, delta=content)
                    yield ReasoningEndEvent(id=reasoning_id)
                case ToolCallStarted(tool_call_id=tc_id, tool_name=name):
                    self._tool_step_index[tc_id] = len(self._trace_steps)
                    self._trace_steps.append(
                        ToolCallStep(
                            id=TraceStepId(value=uuid4()),
                            tool_call_id=tc_id,
                            tool_name=name,
                            input={},
                            output={},
                        )
                    )
                    yield ToolInputStartEvent(tool_call_id=tc_id, tool_name=name)
                case ToolInputAvailable(tool_call_id=tc_id, tool_name=name, input=inp):
                    idx = self._tool_step_index.get(tc_id)
                    if idx is not None:
                        existing = self._trace_steps[idx]
                        if isinstance(existing, ToolCallStep):
                            self._trace_steps[idx] = dataclasses.replace(existing, input=inp)
                    yield ToolInputAvailableEvent(tool_call_id=tc_id, tool_name=name, input=inp)
                case ToolOutputAvailable(tool_call_id=tc_id, output=out):
                    self._finished_tool_call_ids.add(tc_id)
                    idx = self._tool_step_index.get(tc_id)
                    if idx is not None:
                        existing = self._trace_steps[idx]
                        if isinstance(existing, ToolCallStep):
                            self._trace_steps[idx] = dataclasses.replace(existing, output=out)
                    else:
                        logger.warning(
                            "ToolOutputAvailable received without prior ToolCallStarted: "
                            "tool_call_id=%s",
                            tc_id,
                        )
                        self._trace_steps.append(
                            ToolCallStep(
                                id=TraceStepId(value=uuid4()),
                                tool_call_id=tc_id,
                                tool_name="unknown",
                                input={},
                                output=out,
                            )
                        )
                    yield ToolOutputAvailableEvent(tool_call_id=tc_id, output=out)

    @property
    def full_response(self) -> str:
        """集約済みの assistant 応答テキスト"""
        return self._full_response

    @property
    def citations(self) -> tuple[SourceDocument, ...]:
        """収集した参照元教材（出現順）"""
        return tuple(self._citations)

    @property
    def usage(self) -> TokenUsage | None:
        """このターンのトークン使用量（TokenUsage イベントを受け取っていなければ None）"""
        return self._usage

    def build_trace(self) -> Trace | None:
        """集約した trace ステップから Trace を構築する（ステップが無ければ None）"""
        return self._to_trace(self._trace_steps)

    def build_finished_trace(self) -> Trace | None:
        """まだ結果の届いていないツールを除いて Trace を構築する（ステップが無ければ None）

        答え終える前に保存するときに使う。保存した記録には実行中を表す状態がなく、除かないと
        途中で止まったツールが終わったように見えるため。
        """
        return self._to_trace(
            [
                step
                for step in self._trace_steps
                if not isinstance(step, ToolCallStep)
                or step.tool_call_id in self._finished_tool_call_ids
            ]
        )

    @staticmethod
    def _to_trace(steps: list[DomainTraceStep]) -> Trace | None:
        if not steps:
            return None
        return Trace(id=TraceId(value=uuid4()), steps=tuple(steps))
