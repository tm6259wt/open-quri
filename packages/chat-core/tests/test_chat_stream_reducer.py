"""ChatStreamReducer のユニットテスト

ChatEngineEvent → ChatEvent の再構成と、永続化アーティファクト
（full_response / citations / Trace）の集約を検証する。
"""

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
    FigureDrawingEvent,
    ReasoningDeltaEvent,
    ReasoningEndEvent,
    ReasoningStartEvent,
    TextDeltaEvent,
    ToolInputAvailableEvent,
    ToolInputStartEvent,
    ToolOutputAvailableEvent,
)
from quri_chat_core.application.chat_stream_reducer import ChatStreamReducer
from quri_chat_core.domain.trace.trace_step import ThoughtStep, ToolCallStep
from quri_chat_core.domain.value_objects.source_document import SourceDocument


async def _aiter(events: list[ChatEngineEvent]) -> AsyncIterator[ChatEngineEvent]:
    for event in events:
        yield event


async def _run(events: list[ChatEngineEvent]) -> tuple[ChatStreamReducer, list]:
    reducer = ChatStreamReducer()
    emitted = [event async for event in reducer.reduce(_aiter(events))]
    return reducer, emitted


class TestEventReconstruction:
    async def test_text_delta_が_TextDeltaEvent_へ変換され応答に集約される(self) -> None:
        reducer, emitted = await _run([TextDelta(content="こん"), TextDelta(content="にちは")])
        assert emitted == [TextDeltaEvent(content="こん"), TextDeltaEvent(content="にちは")]
        assert reducer.full_response == "こんにちは"

    async def test_citation_は_yield_されず集約のみされる(self) -> None:
        material_id = uuid4()
        citation = SourceDocument(
            source_type="material",
            media_type="text/markdown",
            title="教材",
            excerpt="抜粋",
            material_id=material_id,
        )
        reducer, emitted = await _run([TextDelta(content="a"), citation])
        # citation は ChatEvent として出力されない
        assert emitted == [TextDeltaEvent(content="a")]
        assert reducer.citations == (citation,)

    async def test_reasoning_は_思考本文を_delta_で配信し_ThoughtStep_にも集約する(self) -> None:
        reducer, emitted = await _run(
            [
                ReasoningStarted(id="r1"),
                ReasoningCompleted(id="r1", content="考えた内容"),
            ]
        )
        # 永続化した ThoughtStep と同じ本文をクライアントへも配信する
        # （送信直後と再読込後で思考の表示を一致させるため）
        assert emitted == [
            ReasoningStartEvent(id="r1"),
            ReasoningDeltaEvent(id="r1", delta="考えた内容"),
            ReasoningEndEvent(id="r1"),
        ]
        trace = reducer.build_trace()
        assert trace is not None
        assert len(trace.steps) == 1
        step = trace.steps[0]
        assert isinstance(step, ThoughtStep)
        assert step.content == "考えた内容"

    async def test_content_が空の_reasoning_は_delta_も_ThoughtStep_も作らない(self) -> None:
        reducer, emitted = await _run(
            [ReasoningStarted(id="r1"), ReasoningCompleted(id="r1", content="")]
        )
        assert emitted == [ReasoningStartEvent(id="r1"), ReasoningEndEvent(id="r1")]
        assert reducer.build_trace() is None

    async def test_tool_呼び出しが_ToolCallStep_に集約され_input_output_が反映される(self) -> None:
        reducer, emitted = await _run(
            [
                ToolCallStarted(tool_call_id="tc1", tool_name="keyword_search"),
                ToolInputAvailable(
                    tool_call_id="tc1", tool_name="keyword_search", input={"q": "rag"}
                ),
                ToolOutputAvailable(tool_call_id="tc1", output={"hits": 3}),
            ]
        )
        assert emitted == [
            ToolInputStartEvent(tool_call_id="tc1", tool_name="keyword_search"),
            ToolInputAvailableEvent(
                tool_call_id="tc1", tool_name="keyword_search", input={"q": "rag"}
            ),
            ToolOutputAvailableEvent(tool_call_id="tc1", output={"hits": 3}),
        ]
        trace = reducer.build_trace()
        assert trace is not None
        assert len(trace.steps) == 1
        step = trace.steps[0]
        assert isinstance(step, ToolCallStep)
        assert step.tool_name == "keyword_search"
        assert step.input == {"q": "rag"}
        assert step.output == {"hits": 3}

    async def test_token_usage_は_yield_されず_usage_プロパティに集約される(self) -> None:
        reducer, emitted = await _run(
            [TextDelta(content="a"), TokenUsage(input_tokens=100, output_tokens=20)]
        )
        assert emitted == [TextDeltaEvent(content="a")]
        assert reducer.usage == TokenUsage(input_tokens=100, output_tokens=20)


class TestFinishedTrace:
    async def test_結果が届いていないツールは含めず_終わった順ではなく呼んだ順に並べる(
        self,
    ) -> None:
        reducer, _ = await _run(
            [
                ReasoningStarted(id="r1"),
                ReasoningCompleted(id="r1", content="考えた内容"),
                ToolCallStarted(tool_call_id="tc1", tool_name="first"),
                ToolCallStarted(tool_call_id="tc2", tool_name="running"),
                ToolCallStarted(tool_call_id="tc3", tool_name="last"),
                ToolOutputAvailable(tool_call_id="tc3", output={}),
                ToolOutputAvailable(tool_call_id="tc1", output={"hits": 3}),
            ]
        )

        trace = reducer.build_finished_trace()

        assert trace is not None
        assert [
            step.tool_name if isinstance(step, ToolCallStep) else step.content
            for step in trace.steps
        ] == ["考えた内容", "first", "last"]


class TestToolOutputFallback:
    async def test_先行_ToolCallStarted_なしの_output_は_unknown_step_を補完する(self) -> None:
        reducer, emitted = await _run([ToolOutputAvailable(tool_call_id="orphan", output={"x": 1})])
        assert emitted == [ToolOutputAvailableEvent(tool_call_id="orphan", output={"x": 1})]
        trace = reducer.build_trace()
        assert trace is not None
        step = trace.steps[0]
        assert isinstance(step, ToolCallStep)
        assert step.tool_name == "unknown"
        assert step.tool_call_id == "orphan"
        assert step.output == {"x": 1}


class TestEmptyStream:
    async def test_空ストリームでは何も集約されない(self) -> None:
        reducer, emitted = await _run([])
        assert emitted == []
        assert reducer.full_response == ""
        assert reducer.citations == ()
        assert reducer.build_trace() is None
        assert reducer.usage is None


class TestFigureDrawing:
    async def test_図を書いている合図はそのまま配信し応答の本文には入れない(self) -> None:
        reducer, events = await _run(
            [
                TextDelta(content="前です。"),
                FigureDrawing(drawing=True),
                FigureDrawing(drawing=False),
            ]
        )
        assert events == [
            TextDeltaEvent(content="前です。"),
            FigureDrawingEvent(drawing=True),
            FigureDrawingEvent(drawing=False),
        ]
        assert reducer.full_response == "前です。"
