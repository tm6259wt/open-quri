"""質問で選んだ文の保存と復元。"""

import json
import sqlite3
from pathlib import Path
from uuid import uuid4

import pytest
from httpx import ASGITransport, AsyncClient
from reportlab.pdfgen.canvas import Canvas

from src.main import create_app
from tests.conftest import parse_sse_events

_PASSAGE = {
    "type": "material_passage",
    "material_id": str(uuid4()),
    "page_number": 3,
    "text": "選んだ文です。",
}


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


async def test_機能を切っても選んだ文とページは質問だけに残る(
    client: AsyncClient, ids, disabled_app
) -> None:
    body = _request(ids["slides.pdf"])
    body["focus"]["text"] = "  選んだ\n  文です。"
    response = await client.post("/v1/chat", json=body)
    events = parse_sse_events(response.text)
    thread_id = next(e["data"]["threadId"] for e in events if e["type"] == "data-thread")
    async with AsyncClient(
        transport=ASGITransport(app=disabled_app), base_url="http://testserver"
    ) as disabled:
        detail = await disabled.get(f"/v1/threads/{thread_id}")
    question, answer = detail.json()["messages"]
    assert question["focus"] == body["focus"]
    assert detail.json()["title"] == "p.3 選んだ 文です。"
    assert "focus" not in answer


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
        for text in ("First", "", "Third", "Fourth", "Last"):
            if text:
                pdf.drawString(50, 100, text)
            pdf.showPage()
        pdf.save()
    return materials_dir


@pytest.fixture
def ids(index_conn: sqlite3.Connection) -> dict[str, str]:
    return dict(index_conn.execute("SELECT file_name, id FROM materials"))


@pytest.mark.parametrize(
    "name,expected", [("slides.pdf", True), ("hidden.pdf", False), ("note.md", False)]
)
async def test_公開PDFだけで選んだ文を質問できる(client, ids, name, expected):
    response = await client.get(f"/v1/materials/{ids[name]}")
    assert response.json()["passage_help_enabled"] is expected


def _request(material_id: str, page: int = 3) -> dict:
    return {
        "message": "質問",
        "request_token": str(uuid4()),
        "focus": _PASSAGE | {"material_id": material_id, "page_number": page},
    }


@pytest.mark.parametrize(
    "name,page",
    [
        ("unknown", 1),
        ("hidden.pdf", 1),
        ("note.md", 1),
        ("slides.pdf", 6),
        ("slides.pdf", 2**63),
        ("outside", 1),
        ("missing", 1),
    ],
)
async def test_読めないページなら会話を作らず404(client, ids, materials_dir, name, page, agent_app):
    if name in ("outside", "missing"):
        path = materials_dir / "slides.pdf"
        other = path.rename(materials_dir.parent / path.name)
        if name == "outside":
            path.symlink_to(other)
        name = "slides.pdf"
    response = await client.post(
        "/v1/chat", json=_request(str(uuid4()) if name == "unknown" else ids[name], page)
    )
    assert response.status_code == 404
    _assert_empty(agent_app.state.chat_conn)


def _assert_empty(conn: sqlite3.Connection) -> None:
    assert conn.execute("SELECT count(*) FROM threads").fetchone()[0] == 0
    assert conn.execute("SELECT count(*) FROM messages").fetchone()[0] == 0


@pytest.fixture
def disabled_app(agent_settings, index_conn, fake_engine):
    return create_app(
        agent_settings.model_copy(update={"passage_help_enabled": False}),
        chat_engine=fake_engine,
        index_conn=index_conn,
    )


async def test_機能を切ると質問を保存せず422(disabled_app, ids):
    async with AsyncClient(
        transport=ASGITransport(app=disabled_app), base_url="http://testserver"
    ) as client:
        material_id = ids["slides.pdf"]
        detail = await client.get(f"/v1/materials/{material_id}")
        assert detail.json()["passage_help_enabled"] is False
        response = await client.post("/v1/chat", json=_request(material_id))
        assert response.status_code == 422
        _assert_empty(disabled_app.state.chat_conn)


@pytest.mark.parametrize(
    "page,expected",
    [
        (1, [(1, "First"), (2, "")]),
        (2, [(1, "First"), (2, ""), (3, "Third")]),
        (4, [(2, ""), (3, "Third"), (4, "Fourth"), (5, "Last")]),
        (5, [(3, "Third"), (4, "Fourth"), (5, "Last")]),
    ],
)
async def test_選んだページの前2枚と次の1枚を存在する分だけ渡す(
    client, ids, fake_engine, page, expected
):
    response = await client.post("/v1/chat", json=_request(ids["slides.pdf"], page))
    assert response.status_code == 200
    assert fake_engine.passage.material_title == "講座"
    assert [(p.page_number, p.text) for p in fake_engine.passage.pages] == expected
