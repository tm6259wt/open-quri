"""教材についての質問の、受け付け、保存、AI に渡すページ。"""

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
    assert fake_engine.focus_view is not None
    assert fake_engine.focus_view.material_title == "講座"
    assert fake_engine.focus_view.picture is not None
    assert fake_engine.focus_view.picture.height == 1280
    assert [(p.page_number, p.text) for p in fake_engine.focus_view.pages] == expected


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
    assert fake_engine.focus_view is not None
    assert fake_engine.focus_view.picture is None
    assert fake_engine.focus_view.pages[2].text == "Third"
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
        focus_question_writer=writer,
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
        focus_question_writer=writer,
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


_BOX = {"left": 0.081, "top": 0.641, "width": 0.419, "height": 0.189}


async def _circle(client, material_id, page=2, **changes):
    focus = {
        "type": "material_region",
        "material_id": material_id,
        "page_number": page,
        "box": _BOX,
    }
    return await client.post(
        "/v1/chat",
        json={"message": "ここは？", "request_token": str(uuid4()), "focus": focus | changes},
    )


@pytest.mark.parametrize(
    "changes", [{"box": _BOX | {"width": 1}}, {"box": _BOX | {"height": 0.4}}, {"text": "文"}]
)
async def test_ページをはみ出す範囲や文との同時指定は422(client, ids, changes):
    assert (await _circle(client, ids["slides.pdf"], **changes)).status_code == 422


def _region_pictures(tmp_path, box, draw, rotation=0):
    """縦長（200×400）の 1 ページに描いた物から、AI に渡す 2 枚を作る"""
    from io import BytesIO

    from PIL import Image
    from quri_chat_core.domain.value_objects.message_focus import PageBox

    from src.infrastructure.pdf_file import render_pdf_region

    path = tmp_path / "page.pdf"
    pdf = Canvas(str(path), pagesize=(200, 400))
    pdf.setPageRotation(rotation)
    draw(pdf)
    pdf.showPage()
    pdf.save()
    return [
        Image.open(BytesIO(picture.data)).convert("RGB")
        for picture in render_pdf_region(path, 1, PageBox(*box))
    ]


_ORANGE = (232, 89, 12)


@pytest.mark.parametrize("rotation", [0, 90])
def test_縦長と回転ページで表示上の左上にある赤い四角を囲む(tmp_path, rotation):
    def red_square(pdf):
        pdf.setFillColorRGB(1, 0, 0)
        pdf.rect(*((40, 20, 80, 40) if rotation else (20, 280, 40, 80)), fill=1, stroke=0)

    page, enlarged = _region_pictures(tmp_path, (0.1, 0.1, 0.2, 0.2), red_square, rotation)
    assert page.size == (640, 1280)
    assert page.getpixel((63, 256)) == _ORANGE
    assert page.getpixel((64, 256))[1] < 20
    assert enlarged.getpixel((enlarged.width // 2, enlarged.height // 2)) == (255, 0, 0)


def test_拡大した絵では選んだ所だけがそのままの色で_枠の外は薄い(tmp_path):
    def all_red(pdf):
        pdf.setFillColorRGB(1, 0, 0)
        pdf.rect(0, 0, 200, 400, fill=1, stroke=0)

    _, enlarged = _region_pictures(tmp_path, (0.4, 0.4, 0.2, 0.2), all_red)
    middle = enlarged.height // 2
    row = [enlarged.getpixel((x, middle)) for x in range(enlarged.width)]
    assert row[0] == row[-1] == (255, 153, 153)
    assert row[enlarged.width // 2] == (255, 0, 0)
    assert row.index(_ORANGE) < row.index((255, 0, 0))


def test_範囲がページ全体でも二枚とも四辺に枠が見える(tmp_path):
    for picture in _region_pictures(tmp_path, (0, 0, 1, 1), lambda _pdf: None):
        width, height = picture.size
        x, y = width // 2, height // 2
        for point in ((1, y), (width - 2, y), (x, 1), (x, height - 2)):
            # 拡大した絵は、枠を描いた後の縮小で色がわずかに変わる
            assert picture.getpixel(point) == pytest.approx(_ORANGE, abs=3)


async def test_範囲の画像を作れないなら会話を作らず404(client, ids, agent_app):
    with patch("PIL.Image.Image.save", side_effect=OSError):
        response = await _circle(client, ids["slides.pdf"])
    assert response.status_code == 404
    _assert_nothing_saved(agent_app)


async def test_範囲を選んで聞いた会話を開き直して問いを作れる(
    question_app, ids, agent_settings, index_conn, fake_engine, writer
):
    async with _open(question_app) as client:
        thread = _thread_id(await _circle(client, ids["slides.pdf"]))
    question_app.state.chat_conn.close()
    restarted = create_app(
        agent_settings,
        index_conn=index_conn,
        chat_engine=fake_engine,
        focus_question_writer=writer,
    )
    async with _open(restarted) as client:
        detail = (await client.get(f"/v1/threads/{thread}")).json()
        assert detail["title"] == "p.2 ここは？"
        question, answer = detail["messages"]
        assert question["focus"] == {
            "type": "material_region",
            "material_id": ids["slides.pdf"],
            "page_number": 2,
            "box": _BOX,
        }
        assert "focus" not in answer
        assert (
            await client.post(f"/v1/messages/{answer['id']}/passage-question")
        ).status_code == 200
        view = writer.write.call_args.kwargs["view"]
        assert view.picture.height == 1280
        assert max(view.enlargement.width, view.enlargement.height) <= 1280


@pytest.mark.parametrize("file,page", [("hidden.pdf", 1), ("note.md", 1), ("slides.pdf", 6)])
async def test_公開PDFにない範囲は404(client, ids, file, page, agent_app):
    assert (await _circle(client, ids[file], page)).status_code == 404
    _assert_nothing_saved(agent_app)


async def test_機能を切ると範囲を選んだ質問を保存せず422(disabled_app, ids):
    async with _open(disabled_app) as client:
        assert (await _circle(client, ids["slides.pdf"])).status_code == 422
    _assert_nothing_saved(disabled_app)


async def test_範囲の表がないDBの会話を残して範囲を選んだ質問を保存できる(
    question_app, ids, agent_settings, index_conn, fake_engine
):
    async with _open(question_app) as client:
        old = _thread_id(await _ask(client, ids["slides.pdf"]))
    conn = question_app.state.chat_conn
    conn.execute("DROP TABLE message_region_focus")
    conn.close()
    restarted = create_app(agent_settings, index_conn=index_conn, chat_engine=fake_engine)
    async with _open(restarted) as client:
        new = _thread_id(await _circle(client, ids["slides.pdf"]))
        before = (await client.get(f"/v1/threads/{old}")).json()
        after = (await client.get(f"/v1/threads/{new}")).json()
        assert before["messages"][0]["focus"]["text"] == _PASSAGE["text"]
        assert after["messages"][0]["focus"]["box"] == _BOX


async def _ask_page(client, material_id, page=3):
    focus = {"type": "material_page", "material_id": material_id, "page_number": page}
    return await client.post(
        "/v1/chat",
        json={"message": "このページは？", "request_token": str(uuid4()), "focus": focus},
    )


@pytest.mark.parametrize(
    "file,page", [(None, 1), ("hidden.pdf", 1), ("note.md", 1), ("slides.pdf", 6)]
)
async def test_公開PDFにないページ全体の質問は保存せず404(client, ids, file, page, agent_app):
    material_id = ids[file] if file else str(uuid4())
    assert (await _ask_page(client, material_id, page)).status_code == 404
    _assert_nothing_saved(agent_app)


async def test_機能を切るとページ全体の質問を保存せず422(disabled_app, ids):
    async with _open(disabled_app) as client:
        assert (await _ask_page(client, ids["slides.pdf"])).status_code == 422
    _assert_nothing_saved(disabled_app)


@pytest.mark.parametrize("pictured", [True, False])
async def test_ページ全体の質問にはそのページの文字と作れた画像だけを渡す(
    client, ids, fake_engine, pictured
):
    from contextlib import nullcontext

    with nullcontext() if pictured else patch("PIL.Image.Image.save", side_effect=OSError):
        response = await _ask_page(client, ids["slides.pdf"])
    assert "テスト応答です。" in response.text
    view = fake_engine.focus_view
    assert view.material_title == "講座"
    assert [(p.page_number, p.text) for p in view.pages] == [(3, "Third")]
    if pictured:
        assert view.picture.height == 1280
    else:
        assert view.picture is None


async def test_ページの質問を開き直して同じページから問いを作れる(
    question_app, ids, agent_settings, index_conn, fake_engine, writer
):
    focus = {"type": "material_page", "material_id": ids["slides.pdf"], "page_number": 3}
    async with _open(question_app) as client:
        thread = _thread_id(await _ask_page(client, ids["slides.pdf"]))
    question_app.state.chat_conn.close()
    restarted = create_app(
        agent_settings, index_conn=index_conn, chat_engine=fake_engine, focus_question_writer=writer
    )
    async with _open(restarted) as client:
        path = f"/v1/threads/{thread}"
        detail = (await client.get(path)).json()
        assert detail["title"] == "p.3 このページは？"
        question, answer = detail["messages"]
        assert question["focus"] == focus
        assert "focus" not in answer
        result = await client.post(f"/v1/messages/{answer['id']}/passage-question")
        assert result.status_code == 200
        assert (await client.get(path)).json()["messages"][1]["passage_question"] == result.json()
        view = writer.write.call_args.kwargs["view"]
        assert view.picture.height == 2880
        assert [(p.page_number, p.text) for p in view.pages] == [(3, "Third")]


def _location(material_id: str, page: int = 3) -> dict:
    return {"segments": [{"type": "material", "id": material_id, "page_number": page}]}


def _sequence(response: Response) -> dict:
    return next(e["data"] for e in parse_sse_events(response.text) if e["type"] == "data-sequence")


async def test_見ているページの話なら保存と通知と回答が同じページになる(
    client: AsyncClient, ids: dict[str, str], fake_engine: FakeChatEngine
) -> None:
    from pydantic_ai.messages import ModelResponse, TextPart

    material_id = ids["slides.pdf"]
    page = {"type": "material_page", "material_id": material_id, "page_number": 3}
    with patch(
        "pydantic_ai.models.openai.OpenAIResponsesModel.request",
        return_value=ModelResponse(parts=[TextPart("PAGE")]),
    ):
        response = await client.post(
            "/v1/chat",
            json={
                "message": "このページは何の話ですか？",
                "request_token": str(uuid4()),
                "location": _location(material_id),
            },
        )
    assert _sequence(response)["focus"] == page
    detail = (await client.get(f"/v1/threads/{_thread_id(response)}")).json()
    assert detail["messages"][0]["focus"] == page
    assert detail["title"] == "p.3 このページは何の話ですか？"
    assert fake_engine.focus_view.picture is not None
    assert fake_engine.focus_view.pages[0].text.strip() == "Third"


@pytest.mark.parametrize(
    "segments",
    [
        [{"type": "material", "page_number": 3}],
        [{"type": "material", "id": "不正", "page_number": 3}],
        [{"type": "material", "id": "slides.pdf"}],
        [{"type": "material", "id": "slides.pdf", "page_number": 3}] * 2,
        [{"type": "material", "id": "slides.pdf", "page_number": 6}],
        [{"type": "material", "id": "hidden.pdf", "page_number": 1}],
        [{"type": "material", "id": "note.md", "page_number": 1}],
        [{"type": "material", "id": str(uuid4()), "page_number": 1}],
    ],
)
async def test_表示中のページを特定できなくても通常の回答を返す(client, ids, fake_engine, segments):
    with patch("src.main.PydanticAIPageQuestionSorter.sort") as sort:
        response = await client.post(
            "/v1/chat",
            json={
                "message": "質問",
                "request_token": str(uuid4()),
                "location": {
                    "segments": [
                        s | {"id": ids.get(s["id"], s["id"])} if "id" in s else s for s in segments
                    ]
                },
            },
        )
    assert response.status_code == 200
    assert "focus" not in _sequence(response)
    assert fake_engine.focus_view is None
    sort.assert_not_called()


@pytest.mark.parametrize("disabled", [True, False])
async def test_機能が無効か選択済みなら見分けない(
    disabled, disabled_app, agent_app, ids, fake_engine
):
    material_id = ids["slides.pdf"]
    body = {"request_token": str(uuid4()), "message": "質問", "location": _location(material_id)}
    if not disabled:
        body["focus"] = {"type": "material_page", "material_id": material_id, "page_number": 4}
    async with _open(disabled_app if disabled else agent_app) as client:
        with patch("src.main.PydanticAIPageQuestionSorter.sort") as sort:
            response = await client.post("/v1/chat", json=body)
    sort.assert_not_called()
    assert "focus" not in _sequence(response)
    if disabled:
        assert fake_engine.focus_view is None
    else:
        assert fake_engine.focus_view.page.page_number == 4


async def test_AIが前の仕事を終えるまで待たされても見分ける(client, ids, monkeypatch):
    from quri_chat_core.application.page_question_sorter import PageSortResult

    loop = asyncio.get_running_loop()
    real_time = loop.time
    waited = 0

    async def sort_after_busy(*_args):
        nonlocal waited
        waited = 13
        await asyncio.sleep(0.01)
        return PageSortResult("page")

    # 13 秒を本当には待たず、時計だけを進める
    monkeypatch.setattr(loop, "time", lambda: real_time() + waited)
    material_id = ids["slides.pdf"]
    with patch("src.main.PydanticAIPageQuestionSorter.sort", side_effect=sort_after_busy):
        response = await client.post(
            "/v1/chat",
            json={
                "request_token": str(uuid4()),
                "message": "このページは？",
                "location": _location(material_id),
            },
        )
    assert _sequence(response)["focus"]["page_number"] == 3


@pytest.mark.parametrize("hang", [True, False])
async def test_見分けが失敗しても選択なしで回答する(
    client, ids, fake_engine, hang, monkeypatch, caplog
):
    monkeypatch.setattr("src.application.chat._SORT_TIMEOUT_S", 0.1)

    async def fail(*_args):
        if hang:
            await asyncio.Event().wait()
        raise RuntimeError("ページの本文")

    with patch("src.main.PydanticAIPageQuestionSorter.sort", side_effect=fail) as sort:
        response = await client.post(
            "/v1/chat",
            json={
                "request_token": str(uuid4()),
                "message": "質問",
                "location": _location(ids["slides.pdf"]),
            },
        )
    sort.assert_awaited_once()
    assert ("TimeoutError" if hang else "RuntimeError") in caplog.text
    assert "ページの本文" not in caplog.text
    assert "focus" not in _sequence(response)
    assert fake_engine.focus_view is None


@pytest.mark.parametrize("outcome", ["page", "other"])
async def test_続きと編集では親までの履歴で見分ける(client, ids, outcome):
    from quri_chat_core.application.page_question_sorter import PageSortResult

    async def ask(message, **kwargs):
        return await client.post(
            "/v1/chat",
            json={
                "request_token": str(uuid4()),
                "message": message,
                "location": _location(ids["slides.pdf"]),
                **kwargs,
            },
        )

    with patch(
        "src.main.PydanticAIPageQuestionSorter.sort", return_value=PageSortResult(outcome)
    ) as sort:
        first = await ask("最初")
        thread_id = _thread_id(first)
        second = await ask("続き", thread_id=thread_id)
        edit = await ask(
            "編集",
            thread_id=thread_id,
            parent={"type": "sequence", "sequence_id": _sequence(first)["sequenceId"]},
        )
    assert [[m.content for m in call.args[-1]] for call in sort.await_args_list] == [
        [],
        ["最初", "テスト応答です。"],
        ["最初", "テスト応答です。"],
    ]
    detail = (await client.get(f"/v1/threads/{thread_id}")).json()
    for response in (first, second, edit):
        assert ("focus" in _sequence(response)) == (outcome == "page")
    assert [m.get("focus") for m in detail["messages"][::2]] == [
        _sequence(first).get("focus"),
        _sequence(edit).get("focus"),
    ]
