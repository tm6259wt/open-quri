"""回答が最後まで届かなかったときに、質問が会話に残ることを HTTP から検証する。"""

import asyncio
from collections.abc import AsyncIterator, Awaitable, Callable
from uuid import uuid4

import pytest
from httpx import AsyncClient
from quri_chat_core.application.chat_engine_event import (
    ChatEngineEvent,
    TextDelta,
    ToolCallStarted,
    ToolInputAvailable,
    ToolOutputAvailable,
)
from quri_chat_core.domain.entities.message import Message
from quri_chat_core.domain.value_objects.resolved_scope import ResolvedScope

from tests.conftest import parse_sse_events


class UnfinishedChatEngine:
    """「止まる」を含む質問では途中まで答えて再開を待ち、「失敗」を含む質問では途中で例外を投げる

    「教材」を含む質問では、答える前にツールを 2 つ同時に呼び、1 つだけが終わる。
    """

    def __init__(self) -> None:
        self.histories: list[tuple[str, ...]] = []
        self.answering = asyncio.Event()
        self.resume = asyncio.Event()

    async def stream_response(
        self,
        message: str,
        history: tuple[Message, ...],
        resolved_scope: ResolvedScope | None = None,  # noqa: ARG002
    ) -> AsyncIterator[ChatEngineEvent]:
        self.histories.append(tuple(m.content for m in history))
        if "教材" in message:
            yield ToolCallStarted(tool_call_id="done", tool_name="write_html_artifact")
            yield ToolCallStarted(tool_call_id="running", tool_name="write_slide_artifact")
            yield ToolInputAvailable(
                tool_call_id="done", tool_name="write_html_artifact", input={"title": "勾配"}
            )
            yield ToolOutputAvailable(tool_call_id="done", output={"result": "保存した"})
        yield TextDelta(content="途中まで")
        if "止まる" in message:
            self.answering.set()
            await self.resume.wait()
            yield TextDelta(content="書いた回答の続き")
        if "失敗" in message:
            raise RuntimeError("回答を作れませんでした")


@pytest.fixture
def fake_engine() -> UnfinishedChatEngine:
    """conftest の fake_engine を、答え終えないエンジンで上書きする"""
    return UnfinishedChatEngine()


Send = Callable[..., Awaitable[list[dict]]]


@pytest.fixture
def send(client: AsyncClient) -> Send:
    async def _send(message: str, **body: object) -> list[dict]:
        response = await client.post(
            "/v1/chat", json={"message": message, "request_token": str(uuid4()), **body}
        )
        return parse_sse_events(response.text)

    return _send


async def _only_thread(client: AsyncClient) -> dict:
    [summary] = (await client.get("/v1/threads")).json()["threads"]
    return (await client.get(f"/v1/threads/{summary['id']}")).json()


def _contents(thread: dict) -> list[tuple[str, str]]:
    return [(m["role"], m["content"]) for m in thread["messages"]]


async def test_回答が出ている間に質問はもう保存されている(
    client: AsyncClient, send: Send, fake_engine: UnfinishedChatEngine
) -> None:
    # 強制終了では後始末が動かないので、回答の途中の時点で保存されていることを確かめる
    request = asyncio.create_task(send("止まる質問"))
    await fake_engine.answering.wait()

    assert _contents(await _only_thread(client)) == [("user", "止まる質問")]

    request.cancel()


FINISHED_TOOL = {
    "type": "tool_call",
    "tool_call_id": "done",
    "tool_name": "write_html_artifact",
    "input": {"title": "勾配"},
    "output": {"result": "保存した"},
}


async def test_回答が出ている間に終わったツールの記録はもう質問に付いている(
    client: AsyncClient, send: Send, fake_engine: UnfinishedChatEngine
) -> None:
    request = asyncio.create_task(send("教材を作る途中で止まる質問"))
    await fake_engine.answering.wait()

    [question] = (await _only_thread(client))["messages"]
    # 終わっていないツールは、終わったものとして見えてしまうので残さない
    assert (question["role"], question["trace_steps"]) == ("user", [FINISHED_TOOL])

    request.cancel()


async def test_回答の生成に失敗しても終わったツールの記録が質問に残る(
    client: AsyncClient, send: Send
) -> None:
    await send("教材を作ってから失敗する質問")

    [question] = (await _only_thread(client))["messages"]
    assert (question["role"], question["trace_steps"]) == ("user", [FINISHED_TOOL])


async def test_最後まで答えたらツールの記録は回答だけに付く(
    client: AsyncClient, send: Send
) -> None:
    await send("教材を作る質問")

    question, answer = (await _only_thread(client))["messages"]
    assert question["trace_steps"] == []
    assert FINISHED_TOOL in answer["trace_steps"]


async def test_回答の途中で取り消されても質問が残る(
    client: AsyncClient, send: Send, fake_engine: UnfinishedChatEngine
) -> None:
    request = asyncio.create_task(send("止まる質問"))
    await fake_engine.answering.wait()
    request.cancel()
    await asyncio.wait([request])

    assert _contents(await _only_thread(client)) == [("user", "止まる質問")]


async def test_回答の生成に失敗しても質問が残り次の質問の文脈に入る(
    client: AsyncClient, send: Send, fake_engine: UnfinishedChatEngine
) -> None:
    await send("失敗する質問")
    thread = await _only_thread(client)
    assert _contents(thread) == [("user", "失敗する質問")]

    await send("次の質問", thread_id=thread["id"])

    assert fake_engine.histories[-1] == ("失敗する質問",)
    assert _contents(await _only_thread(client)) == [
        ("user", "失敗する質問"),
        ("user", "次の質問"),
        ("assistant", "途中まで"),
    ]


async def test_編集した質問の回答に失敗したら編集前の枝を表示したままにする(
    client: AsyncClient, send: Send
) -> None:
    await send("最初の質問")
    before = await _only_thread(client)

    await send("失敗する編集", thread_id=before["id"], parent={"type": "root"})

    after = await _only_thread(client)
    assert _contents(after) == _contents(before)
    assert after["current_leaf_sequence_id"] == before["current_leaf_sequence_id"]
    # 編集した質問は、別のバージョンとして残る
    assert after["messages"][0]["sibling_count"] == 2


async def test_後の質問に先に答えてもAIにも画面にも各質問の直後にその回答を渡す(
    client: AsyncClient, send: Send, fake_engine: UnfinishedChatEngine
) -> None:
    first = asyncio.create_task(send("途中で止まる質問"))
    try:
        await asyncio.wait_for(fake_engine.answering.wait(), timeout=5)
        thread_id = (await _only_thread(client))["id"]
        await send("次の質問", thread_id=thread_id)
    finally:
        fake_engine.resume.set()
        await first

    await send("最後の質問", thread_id=thread_id)

    in_pairs = ("途中で止まる質問", "途中まで書いた回答の続き", "次の質問", "途中まで")
    assert fake_engine.histories[-1] == in_pairs
    shown = (await client.get(f"/v1/threads/{thread_id}")).json()["messages"]
    assert tuple(message["content"] for message in shown[:4]) == in_pairs
