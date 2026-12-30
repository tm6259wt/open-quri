"""教材の文を選んで聞く質問の、受け付け、保存、AI に渡すページ。"""

import asyncio
import json
import sqlite3
from pathlib import Path
from unittest.mock import AsyncMock, patch
from uuid import uuid4

import pytest
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient, Response
from reportlab.pdfgen.canvas import Canvas

from src.config import AgentSettings
from src.main import create_app
from tests.conftest import FakeChatEngine, parse_sse_events

_PASSAGE = {
    "type": "material_passage",
    "material_id": "00000000-0000-0000-0000-000000000001",
    "page_number": 3,
    "text": "  選んだ\n  文です。",
}
# 2 ページ目は白紙
_PAGE_TEXTS = ("First", "", "Third", "Fourth", "Last")


@pytest.fixture
def materials_dir(materials_dir: Path) -> Path:
    manifest = materials_dir / "manifest.json"
    data = json.loads(manifest.read_text())
    data["courses"][0]["lectures"][0]["materials"] = [
        {"file": "slides.pdf", "title": "講座"},
        {"file": "hidden.pdf", "title": "草稿", "visible": False},
        {"file": "note.md", "title": "メモ"},
    ]
    manifest.write_text(json.dumps(data))
    (materials_dir / "note.md").write_text("メモ")
    for name in ("slides.pdf", "hidden.pdf"):
        pdf = Canvas(str(materials_dir / name))
        for text in _PAGE_TEXTS:
            if text:
                pdf.drawString(50, 100, text)
            pdf.showPage()
        pdf.save()
    return materials_dir


@pytest.fixture
def ids(index_conn: sqlite3.Connection) -> dict[str, str]:
    """ファイル名から教材の ID を引く表"""
    return dict(index_conn.execute("SELECT file_name, id FROM materials"))


@pytest.fixture
def disabled_app(
    agent_settings: AgentSettings, index_conn: sqlite3.Connection, fake_engine: FakeChatEngine
) -> FastAPI:
    """PASSAGE_HELP_ENABLED=false で、同じ会話の DB を開いたアプリ"""
    return create_app(
        agent_settings.model_copy(update={"passage_help_enabled": False}),
        chat_engine=fake_engine,
        index_conn=index_conn,
    )


def _open(app: FastAPI) -> AsyncClient:
    return AsyncClient(transport=ASGITransport(app=app), base_url="http://testserver")


async def _ask(client: AsyncClient, material_id: str, page: int = 3) -> Response:
    return await client.post(
        "/v1/chat",
        json={
            "message": "質問",
            "request_token": str(uuid4()),
            "focus": _PASSAGE | {"material_id": material_id, "page_number": page},
        },
    )


def _thread_id(response: Response) -> str:
    events = parse_sse_events(response.text)
    return next(e["data"]["threadId"] for e in events if e["type"] == "data-thread")


def _assert_nothing_saved(app: FastAPI) -> None:
    conn = app.state.chat_conn
    assert conn.execute("SELECT count(*) FROM threads").fetchone()[0] == 0
    assert conn.execute("SELECT count(*) FROM messages").fetchone()[0] == 0


@pytest.mark.parametrize(
    "invalid",
    [{"page_number": 0}, {"text": ""}, {"text": "文" * 2001}, {"extra": 1}, {"type": "other"}],
)
async def test_不正な選択は受け付けない(client: AsyncClient, invalid: dict) -> None:
    response = await client.post(
        "/v1/chat",
        json={"message": "質問", "request_token": str(uuid4()), "focus": _PASSAGE | invalid},
    )
    assert response.status_code == 422


async def test_選んだ文とページは質問だけに残る(client: AsyncClient, ids: dict[str, str]) -> None:
    response = await _ask(client, ids["slides.pdf"])
    detail = await client.get(f"/v1/threads/{_thread_id(response)}")
    question, answer = detail.json()["messages"]
    assert question["focus"] == _PASSAGE | {"material_id": ids["slides.pdf"]}
    assert "focus" not in answer


async def test_文を選んで始めた会話の題はページと文になる(
    client: AsyncClient, ids: dict[str, str]
) -> None:
    response = await _ask(client, ids["slides.pdf"])
    detail = await client.get(f"/v1/threads/{_thread_id(response)}")
    assert detail.json()["title"] == "p.3 選んだ 文です。"


@pytest.mark.parametrize(
    ("page", "expected"),
    [
        (1, [(1, "First"), (2, "")]),
        (2, [(1, "First"), (2, ""), (3, "Third")]),
        (4, [(2, ""), (3, "Third"), (4, "Fourth"), (5, "Last")]),
        (5, [(3, "Third"), (4, "Fourth"), (5, "Last")]),
    ],
)
async def test_2ページ前から次のページまでを存在する分だけ渡す(
    client: AsyncClient,
    ids: dict[str, str],
    fake_engine: FakeChatEngine,
    page: int,
    expected: list[tuple[int, str]],
) -> None:
    response = await _ask(client, ids["slides.pdf"], page)
    assert response.status_code == 200
    assert fake_engine.passage is not None
    assert fake_engine.passage.material_title == "講座"
    assert fake_engine.passage.picture is not None
    assert fake_engine.passage.picture.height == 1280
    assert [(p.page_number, p.text) for p in fake_engine.passage.pages] == expected


@pytest.mark.parametrize(
    ("name", "page"),
    [("hidden.pdf", 1), ("note.md", 1), ("slides.pdf", 6), ("slides.pdf", 2**63)],
)
async def test_読めないページへの質問は会話を作らず404(
    client: AsyncClient, agent_app: FastAPI, ids: dict[str, str], name: str, page: int
) -> None:
    response = await _ask(client, ids[name], page)
    assert response.status_code == 404
    _assert_nothing_saved(agent_app)


async def test_ない教材への質問は会話を作らず404(client: AsyncClient, agent_app: FastAPI) -> None:
    response = await _ask(client, str(uuid4()))
    assert response.status_code == 404
    _assert_nothing_saved(agent_app)


async def test_教材の置き場所の外を指すリンクは開かず404でログに理由を残す(
    client: AsyncClient,
    agent_app: FastAPI,
    ids: dict[str, str],
    materials_dir: Path,
    caplog: pytest.LogCaptureFixture,
) -> None:
    link = materials_dir / "slides.pdf"
    link.symlink_to(link.rename(materials_dir.parent / "outside.pdf"))
    response = await _ask(client, ids["slides.pdf"])
    assert response.status_code == 404
    assert "slides.pdf" in caplog.text
    _assert_nothing_saved(agent_app)


async def test_索引にあるのにファイルがなければ404でログに理由を残す(
    client: AsyncClient,
    agent_app: FastAPI,
    ids: dict[str, str],
    materials_dir: Path,
    caplog: pytest.LogCaptureFixture,
) -> None:
    (materials_dir / "slides.pdf").unlink()
    response = await _ask(client, ids["slides.pdf"])
    assert response.status_code == 404
    assert "slides.pdf" in caplog.text
    _assert_nothing_saved(agent_app)


@pytest.mark.parametrize(
    ("name", "expected"), [("slides.pdf", True), ("hidden.pdf", False), ("note.md", False)]
)
async def test_教材の詳細は公開のPDFだけ文を選んで聞けると返す(
    client: AsyncClient, ids: dict[str, str], name: str, expected: bool
) -> None:
    response = await client.get(f"/v1/materials/{ids[name]}")
    assert response.json()["passage_help_enabled"] is expected


async def test_機能を切ると質問を保存せず422(disabled_app: FastAPI, ids: dict[str, str]) -> None:
    async with _open(disabled_app) as client:
        detail = await client.get(f"/v1/materials/{ids['slides.pdf']}")
        assert detail.json()["passage_help_enabled"] is False
        response = await _ask(client, ids["slides.pdf"])
    assert response.status_code == 422
    _assert_nothing_saved(disabled_app)


async def test_機能を切っても前に選んだ文は読める(
    client: AsyncClient, disabled_app: FastAPI, ids: dict[str, str]
) -> None:
    thread_id = _thread_id(await _ask(client, ids["slides.pdf"]))
    async with _open(disabled_app) as disabled:
        detail = await disabled.get(f"/v1/threads/{thread_id}")
    assert detail.json()["messages"][0]["focus"]["text"] == _PASSAGE["text"]


async def test_画像を作れなくても文字で説明を返す(
    client: AsyncClient,
    ids: dict[str, str],
    fake_engine: FakeChatEngine,
    caplog: pytest.LogCaptureFixture,
) -> None:
    with patch("PIL.Image.Image.save", side_effect=OSError):
        response = await _ask(client, ids["slides.pdf"])
    assert "テスト応答です。" in response.text
    assert fake_engine.passage is not None
    assert fake_engine.passage.picture is None
    assert fake_engine.passage.pages[2].text == "Third"
    assert "画像" in caplog.text


@pytest.fixture
def writer() -> AsyncMock:
    stub = AsyncMock()
    stub.write.return_value = "何が変わりますか？"
    return stub


@pytest.fixture
def question_app(agent_settings, index_conn, fake_engine, writer) -> FastAPI:
    return create_app(
        agent_settings,
        index_conn=index_conn,
        chat_engine=fake_engine,
        passage_question_writer=writer,
    )


@pytest.fixture
async def explanation(question_app, ids) -> tuple[str, str]:
    async with _open(question_app) as client:
        thread = _thread_id(await _ask(client, ids["slides.pdf"]))
        answer = (await client.get(f"/v1/threads/{thread}")).json()["messages"][1]
        return thread, f"/v1/messages/{answer['id']}/passage-question"


async def test_説明だけに教材の例で考える問いを残す(question_app, explanation, writer) -> None:
    thread, url = explanation
    async with _open(question_app) as client:
        path = f"/v1/threads/{thread}"
        question, answer = (await client.get(path)).json()["messages"]
        assert "passage_question" not in answer
        assert (await client.post(url)).json() == {"text": "何が変わりますか？"}
        assert (await client.get(path)).json()["messages"] == [
            question,
            answer | {"passage_question": {"text": "何が変わりますか？"}},
        ]
        args = writer.write.call_args.kwargs
        assert args["view"].picture.height == 2880
        assert args["question"] == "質問"
        assert args["explanation"] == answer["content"]


async def test_モデルが失敗したら502で次に作り直す(question_app, explanation, writer):
    writer.write.side_effect = [TimeoutError(), "何が違いますか？"]
    async with _open(question_app) as client:
        _, url = explanation
        assert (await client.post(url)).status_code == 502
        assert (await client.post(url)).json() == {"text": "何が違いますか？"}


async def _post_until_disconnect(app, url, waiting, disconnected):
    async def receive():
        waiting.set()
        await disconnected.wait()
        return {"type": "http.disconnect"}

    await app(
        {
            "type": "http",
            "method": "POST",
            "path": url,
            "headers": [(b"host", b"testserver")],
            "query_string": b"",
        },
        receive,
        AsyncMock(),
    )


@pytest.mark.parametrize("remaining", [False, True])
async def test_最後の一人が切断したときだけ作成を止める(
    question_app, explanation, writer, remaining
):
    started, release, stopped = asyncio.Event(), asyncio.Event(), asyncio.Event()

    async def write(**_kwargs):
        started.set()
        try:
            await release.wait()
            return "何が違いますか？"
        finally:
            stopped.set()

    writer.write.side_effect = write
    _, url = explanation
    waiting, disconnected = asyncio.Event(), asyncio.Event()
    async with asyncio.timeout(5), _open(question_app) as client:
        first = asyncio.create_task(
            _post_until_disconnect(question_app, url, waiting, disconnected)
        )
        try:
            await started.wait()
            await waiting.wait()
            if remaining:
                second = asyncio.create_task(client.post(url))
            response = await client.post(
                "/v1/chat", json={"request_token": str(uuid4()), "message": "別の会話"}
            )
            assert response.status_code == 200
            disconnected.set()
            await first
            if remaining:
                assert not stopped.is_set()
                release.set()
                assert (await second).json() == {"text": "何が違いますか？"}
                writer.write.assert_awaited_once()
            else:
                await stopped.wait()
                release.set()
                assert (await client.post(url)).status_code == 200
                assert writer.write.await_count == 2
        finally:
            release.set()
            await asyncio.gather(first, return_exceptions=True)


@pytest.mark.parametrize("text", [None, "何が起きますか？"])
async def test_問いの有無を再起動後も覚えている(
    text,
    question_app,
    explanation,
    writer,
    agent_settings,
    index_conn,
    fake_engine,
):
    thread, url = explanation
    writer.write.return_value = text
    async with _open(question_app) as client:
        first = await client.post(url)
        assert first.status_code == (200 if text else 204)
        if not text:
            assert first.content == b""
            assert (
                "passage_question"
                not in (await client.get(f"/v1/threads/{thread}")).json()["messages"][1]
            )
    question_app.state.chat_conn.close()
    restarted = create_app(
        agent_settings,
        index_conn=index_conn,
        chat_engine=fake_engine,
        passage_question_writer=writer,
    )
    async with _open(restarted) as client:
        again = await client.post(url)
        assert (again.status_code, again.content) == (first.status_code, first.content)
        writer.write.assert_awaited_once()


async def test_質問を編集した枝には元の問いが出ない(
    question_app, explanation, disabled_app, writer
):
    thread, url = explanation
    path = f"/v1/threads/{thread}"
    async with _open(question_app) as client, _open(disabled_app) as disabled:
        assert (await client.post(url)).status_code == 200
        assert (await disabled.post(url)).status_code == 404
        assert (await disabled.get(path)).json()["messages"][1]["passage_question"]
        assert (await client.post(f"/v1/messages/{uuid4()}/passage-question")).status_code == 404
        await client.post(
            "/v1/chat",
            json={
                "thread_id": thread,
                "message": "編集後",
                "request_token": str(uuid4()),
                "parent": {"type": "root"},
            },
        )
        messages = (await client.get(path)).json()["messages"]
        assert messages[0]["content"] == "編集後"
        for message in messages:
            assert "passage_question" not in message
            assert (
                await client.post(f"/v1/messages/{message['id']}/passage-question")
            ).status_code == 409
        writer.write.assert_awaited_once()


async def test_問いを出さない判断だけを一行に記録する(
    agent_settings, index_conn, fake_engine, ids, tmp_path
):
    from unittest.mock import Mock

    from pydantic_ai.messages import ModelResponse, ToolCallPart
    from pydantic_ai.models.function import FunctionModel

    def decline(_messages, info):
        tool = next(t.name for t in info.output_tools if t.name.endswith("NoQuestion"))
        return ModelResponse(parts=[ToolCallPart(tool, {"reason": "no case"})])

    trace = tmp_path / "trace.jsonl"
    provider = Mock()
    provider.create_chat_model.return_value = FunctionModel(decline)
    app = create_app(
        agent_settings.model_copy(update={"quri_trace": True, "quri_trace_file": str(trace)}),
        index_conn=index_conn,
        chat_engine=fake_engine,
        llm_provider=provider,
    )
    async with _open(app) as client:
        thread = _thread_id(await _ask(client, ids["slides.pdf"]))
        answer = (await client.get(f"/v1/threads/{thread}")).json()["messages"][1]
        for _ in range(2):
            assert (
                await client.post(f"/v1/messages/{answer['id']}/passage-question")
            ).status_code == 204
    row = json.loads(trace.read_text())
    assert row["kind"] == "passage_question"
    assert row["thread_id"] == thread
    assert row["message_id"] == answer["id"]
    assert row["page"] == 3 and row["passage"] == _PASSAGE["text"]
    assert row["decision"] is None
    assert row["tries"][0]["problems"] == ["no case"]
    assert row["tries"][0]["elapsed_s"] >= 0
    assert row["model"] and len(row["write_sha256"]) == len(row["check_sha256"]) == 64
