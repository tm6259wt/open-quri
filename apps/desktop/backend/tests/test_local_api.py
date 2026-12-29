"""ローカルの API が組み立てるチャットのエンジンのテスト"""

import asyncio
import json
from collections.abc import AsyncIterator
from pathlib import Path
from typing import Any

from pydantic_ai.messages import ModelMessage, ToolReturnPart
from pydantic_ai.models import Model
from pydantic_ai.models.function import AgentInfo, DeltaToolCall, FunctionModel
from quri_chat_core.application.chat_engine_event import TextDelta
from quri_chat_core.infrastructure.pydantic_ai_engine import PydanticAIChatEngine

from quri_desktop_backend.artifacts import HTML, MARKDOWN, SLIDES, ArtifactRepository
from quri_desktop_backend.html.tools import html_tools
from quri_desktop_backend.local_api import ConnectedChatEngine, create_chat_engine
from quri_desktop_backend.local_files.folders import LocalFolders
from quri_desktop_backend.local_files.tools import local_file_tools
from quri_desktop_backend.markdown.tools import markdown_tools
from quri_desktop_backend.slides.tools import slide_tools


async def _check(_markdown: str) -> dict[str, Any]:
    return {"overflowing": [], "invalidFigures": [], "figureIssues": []}


def _loading_model(loads: list[str], sent: list[list[ModelMessage]]) -> FunctionModel:
    """loads の capability を 1 つずつ読み込んでから答えるモデル"""

    async def stream(
        messages: list[ModelMessage],
        info: AgentInfo,
    ) -> AsyncIterator[str | dict[int, DeltaToolCall]]:
        sent.append(list(messages))
        loaded = len(_load_returns(messages))
        if loaded < len(loads):
            yield {
                0: DeltaToolCall(
                    name="load_capability",
                    json_args=json.dumps({"id": loads[loaded]}),
                    tool_call_id=f"call_load_{loaded}",
                )
            }
            return
        yield "スライドを作りました。"

    return FunctionModel(stream_function=stream)


def _load_returns(messages: list[ModelMessage]) -> list[Any]:
    return [
        part.content
        for message in messages
        for part in message.parts
        if isinstance(part, ToolReturnPart) and part.tool_name == "load_capability"
    ]


def _answer(loads: list[str], tmp_path: Path) -> tuple[str, list[Any], str]:
    """エンジンに答えさせ、回答の本文、load_capability の結果、最後にモデルに送った会話の文を返す"""
    sent: list[list[ModelMessage]] = []
    engine = create_chat_engine(
        _loading_model(loads, sent),
        shared_tools=[
            *slide_tools(repo=ArtifactRepository(tmp_path, kind=SLIDES), check=_check),
            *html_tools(repo=ArtifactRepository(tmp_path, kind=HTML), check=_check),
            *markdown_tools(repo=ArtifactRepository(tmp_path, kind=MARKDOWN)),
            *local_file_tools(folders=LocalFolders(tmp_path / "local-folders.json")),
        ],
        project_tools=[],
    )

    async def collect() -> list[Any]:
        return [e async for e in engine.stream_response("スライドを作って", ())]

    events = asyncio.run(collect())
    text = "".join(e.content for e in events if isinstance(e, TextDelta))
    # 読み込んだ指示は、pydantic-ai の版によって load_capability の結果か、その後のメッセージで届く
    sent_text = "\n".join(
        str(getattr(part, "content", "")) for message in sent[-1] for part in message.parts
    )
    return text, _load_returns(sent[-1]), sent_text


def test_スライドの図の種類の書き方を_使う種類だけ読み込める(tmp_path: Path) -> None:
    _, returns, sent_text = _answer(["figure-sequence"], tmp_path)

    assert len(returns) == 1
    assert "How to write a `sequence` figure" in sent_text
    assert "How to write a `bars` figure" not in sent_text


def test_図の種類の読み込みは2種類までで_3つ目は断られ文章で答えを続ける(tmp_path: Path) -> None:
    # 図の種類の読み込みは、スライドのツールの上限とは別の枠で数える（AnswerLimits）
    text, returns, _ = _answer(["figure-bars", "figure-tree", "figure-steps"], tmp_path)

    assert text == "スライドを作りました。"
    assert [isinstance(content, dict) for content in returns] == [True, True, False]


def test_一覧にないidや読み込み済みのidの読み込みは断られ_文章で答えを続ける(
    tmp_path: Path,
) -> None:
    # pydantic-ai の版によらず、再試行の上限で回答ごと失わない（CapabilityLoadGuard）
    text, returns, _ = _answer(["keyword_search", "figure-bars", "figure-bars"], tmp_path)

    assert text == "スライドを作りました。"
    assert [isinstance(content, dict) for content in returns] == [False, True, False]


def test_answers_with_model_connected_when_message_is_sent() -> None:
    """AI への接続を替えたら、アプリを起動し直さなくても、次の質問から新しい接続で答える"""

    def answering(text: str) -> FunctionModel:
        async def stream(_messages: list[ModelMessage], _info: AgentInfo) -> AsyncIterator[str]:
            yield text

        return FunctionModel(stream_function=stream)

    connected = answering("ChatGPT のプランで答えました。")

    async def current_model() -> Model:
        return connected

    async def ignore_failure(_model: Model, _error: Exception) -> None:
        return None

    engine = ConnectedChatEngine(
        current_model, lambda model: PydanticAIChatEngine(model=model), ignore_failure
    )

    async def ask() -> str:
        events = [e async for e in engine.stream_response("質問", ())]
        return "".join(e.content for e in events if isinstance(e, TextDelta))

    before = asyncio.run(ask())
    connected = answering("API キーで答えました。")
    after = asyncio.run(ask())

    assert before == "ChatGPT のプランで答えました。"
    assert after == "API キーで答えました。"
