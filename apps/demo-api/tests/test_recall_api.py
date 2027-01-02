import asyncio
import json
import sqlite3
from pathlib import Path
from uuid import uuid4

import pytest
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient
from reportlab.pdfgen.canvas import Canvas

from src.config import AgentSettings
from src.main import create_app
from tests.conftest import FakeChatEngine, parse_sse_events


@pytest.fixture
def agent_settings(agent_settings: AgentSettings) -> AgentSettings:
    return agent_settings.model_copy(update={"recall_enabled": True})


async def test_残せるときは設定で知らせる(client: AsyncClient) -> None:
    assert (await client.get("/v1/users/me/settings")).json()["recall_enabled"] is True


_ITEMS = "/v1/recall-items"
_LIST = "/v1/users/me/recall"


@pytest.fixture
def materials_dir(materials_dir: Path) -> Path:
    manifest = materials_dir / "manifest.json"
    data = json.loads(manifest.read_text())
    data["courses"][0]["lectures"][0]["materials"].extend(
        [
            {"file": "book.pdf", "title": "本文"},
            {"file": "draft.pdf", "title": "草稿", "visible": False},
        ]
    )
    manifest.write_text(json.dumps(data))
    for name in ("book.pdf", "draft.pdf"):
        pdf = Canvas(str(materials_dir / name))
        pdf.drawString(30, 50, "First")
        pdf.save()
    return materials_dir


@pytest.fixture
def passage(index_conn: sqlite3.Connection) -> dict:
    material_id = index_conn.execute(
        "SELECT id FROM materials WHERE file_name='book.pdf'"
    ).fetchone()[0]
    return {
        "type": "material_passage",
        "material_id": material_id,
        "page_number": 1,
        "text": "選んだ文",
    }


def _keep(passage: dict, **options: object) -> dict:
    return {"type": "passage", "passage": passage, "utc_offset_minutes": 540, **options}


async def test_選んだ文を講義の題で残す(client: AsyncClient, passage: dict) -> None:
    response = await client.post(_ITEMS, json=_keep(passage))
    assert response.status_code == 201
    item = response.json()
    assert item["title"] == "ニューラルネットワーク"
    assert item["focus"] == passage
    assert item["status"] == "writing"
    assert (await client.get(_LIST)).json() == {"items": [item]}


async def test_同じ所を二度残しても増えない(client: AsyncClient, passage: dict) -> None:
    first = await client.post(_ITEMS, json=_keep(passage))
    second = await client.post(_ITEMS, json=_keep(passage, replaces=str(uuid4())))
    assert second.status_code == 200
    assert second.json() == first.json()
    assert (await client.get(_LIST)).json() == {"items": [first.json()]}


async def test_見ていた物だけ入れ替えられる(client: AsyncClient, passage: dict) -> None:
    current = (await client.post(_ITEMS, json=_keep(passage))).json()
    other = _keep(passage | {"text": "別の文"})
    for request in (other, other | {"replaces": str(uuid4())}):
        conflict = await client.post(_ITEMS, json=request)
        assert conflict.status_code == 409
        assert conflict.json()["current"] == current
    changed = await client.post(_ITEMS, json=other | {"replaces": current["id"]})
    assert changed.status_code == 201
    assert changed.json()["focus"] == other["passage"]
    assert (await client.get(_LIST)).json() == {"items": [changed.json()]}


async def test_消すと同じ日にも同じ所にも残せる(client: AsyncClient, passage: dict) -> None:
    old = (await client.post(_ITEMS, json=_keep(passage))).json()
    for _ in range(2):
        assert (await client.delete(f"{_ITEMS}/{old['id']}")).status_code == 204
    assert (await client.delete(f"{_ITEMS}/{uuid4()}")).status_code == 404
    assert (await client.get(_LIST)).json() == {"items": []}
    new = await client.post(_ITEMS, json=_keep(passage, replaces=old["id"]))
    assert new.status_code == 201
    assert new.json()["id"] != old["id"]


@pytest.mark.parametrize("name", ["missing", "draft.pdf", "nn.txt", "book.pdf"])
async def test_読めないページは残せない(
    client: AsyncClient, index_conn: sqlite3.Connection, passage: dict, name: str
) -> None:
    row = index_conn.execute("SELECT id FROM materials WHERE file_name=?", (name,)).fetchone()
    target = passage | {
        "material_id": row[0] if row else str(uuid4()),
        "page_number": 2 if name == "book.pdf" else 1,
    }
    assert (await client.post(_ITEMS, json=_keep(target))).status_code == 404
    assert (await client.get(_LIST)).json() == {"items": []}


async def _talk(client: AsyncClient, **body: object) -> list[dict]:
    await client.post("/v1/chat", json={"message": "質問", "request_token": str(uuid4()), **body})
    [thread] = (await client.get("/v1/threads")).json()["threads"]
    return (await client.get(f"/v1/threads/{thread['id']}")).json()["messages"]


def _explanation(message_id: str) -> dict:
    return {"type": "explanation", "message_id": message_id, "utc_offset_minutes": 0}


@pytest.mark.parametrize(
    "selection",
    [
        {"type": "material_passage", "text": "選んだ文"},
        {"type": "material_region", "box": {"left": 0.1, "top": 0.2, "width": 0.3, "height": 0.4}},
        {"type": "material_page"},
    ],
)
@pytest.mark.parametrize("with_question", [False, True])
async def test_説明の後の問いがあっても元の所を残す(
    client: AsyncClient, agent_app: FastAPI, passage: dict, selection: dict, with_question: bool
) -> None:
    focus = {"material_id": passage["material_id"], "page_number": 1, **selection}
    question, answer = await _talk(client, focus=focus)
    if with_question:
        db = agent_app.state.chat_conn
        with db:
            db.execute(
                "INSERT INTO passage_questions SELECT id,'問い' FROM messages WHERE external_id=?",
                (answer["id"],),
            )
    assert (await client.post(_ITEMS, json=_explanation(question["id"]))).status_code == 404
    response = await client.post(_ITEMS, json=_explanation(answer["id"]))
    assert response.status_code == 201
    assert response.json()["focus"] == focus
    assert (await client.get(_LIST)).json() == {"items": [response.json()]}
    assert (
        agent_app.state.chat_conn.execute("SELECT explanation_id FROM recall_items").fetchone()[0]
        == answer["id"]
    )


@pytest.mark.parametrize(
    "settings",
    [{}, {"recall_enabled": False}, {"recall_enabled": True, "passage_help_enabled": False}],
)
async def test_無効なら設定に出ず三つの操作もできない(
    agent_settings: AgentSettings,
    index_conn: sqlite3.Connection,
    settings: dict,
    passage: dict,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.delenv("RECALL_ENABLED", raising=False)
    config = AgentSettings(
        _env_file=None, **(agent_settings.model_dump(exclude={"recall_enabled"}) | settings)
    )
    app = create_app(config, index_conn=index_conn, chat_engine=FakeChatEngine())
    async with AsyncClient(
        transport=ASGITransport(app=app), base_url="http://testserver"
    ) as client:
        assert (await client.get("/v1/users/me/settings")).json() == {"display_locale": "ja"}
        assert (await client.get(_LIST)).status_code == 404
        assert (await client.post(_ITEMS, json=_keep(passage))).status_code == 404
        assert (await client.delete(f"{_ITEMS}/{uuid4()}")).status_code == 404


async def test_対象のない説明と不明な発言は残せない(client: AsyncClient) -> None:
    _, answer = await _talk(client)
    for message_id in (answer["id"], str(uuid4())):
        assert (await client.post(_ITEMS, json=_explanation(message_id))).status_code == 404
    assert (await client.get(_LIST)).json() == {"items": []}


async def test_説明が届かなかった質問からは残せない(
    client: AsyncClient, passage: dict, agent_app: FastAPI
) -> None:
    question, answer = await _talk(client, focus=passage)
    db = agent_app.state.chat_conn
    with db:
        db.execute("DELETE FROM messages WHERE external_id=?", (answer["id"],))
    assert (await client.post(_ITEMS, json=_explanation(question["id"]))).status_code == 404
    assert (await client.get(_LIST)).json() == {"items": []}


@pytest.mark.parametrize(
    "invalid",
    [
        {"utc_offset_minutes": 841},
        {"utc_offset_minutes": -841},
        {"message_id": str(uuid4())},
        {"passage": {"type": "material_page", "material_id": str(uuid4()), "page_number": 1}},
    ],
)
async def test_時差の範囲外や説明と文の混在やページの直接指定は断る(
    client: AsyncClient, passage: dict, invalid: dict
) -> None:
    assert (await client.post(_ITEMS, json=_keep(passage) | invalid)).status_code == 422


async def test_前の版の会話を開いて残した所は再起動しても読める(
    agent_settings: AgentSettings, index_conn: sqlite3.Connection, passage: dict
) -> None:
    schema = Path(__file__).with_name("fixtures") / "chat_1be071be.sql"
    thread_id = str(uuid4())
    sent = "2027-01-01T00:00:00Z"
    db = sqlite3.connect(agent_settings.chat_db_path)
    with db:
        db.executescript(schema.read_text())
        db.execute(
            "INSERT INTO threads(id,external_id,title,created_at,updated_at,current_leaf_sequence_id) VALUES (1,?,'前の会話',?,?,1)",
            (thread_id, sent, sent),
        )
        db.execute(
            "INSERT INTO sequences(id,external_id,thread_id,created_at) VALUES(1,?,1,?)",
            (str(uuid4()), sent),
        )
        db.execute(
            "INSERT INTO messages(external_id,sequence_id,role,content,sent_at) VALUES(?,1,'user','前の質問',?)",
            (str(uuid4()), sent),
        )
    db.close()

    def open_app() -> AsyncClient:
        app = create_app(agent_settings, index_conn=index_conn, chat_engine=FakeChatEngine())
        return AsyncClient(transport=ASGITransport(app=app), base_url="http://testserver")

    async with open_app() as first:
        [question] = (await first.get(f"/v1/threads/{thread_id}")).json()["messages"]
        assert question["content"] == "前の質問"
        saved = await first.post(_ITEMS, json=_keep(passage))
        assert saved.status_code == 201
    async with open_app() as second:
        assert (await second.get(_LIST)).json() == {"items": [saved.json()]}


async def test_会話と同時に何度残しても両方読める(client: AsyncClient, passage: dict) -> None:
    async def talk(i: int) -> str:
        response = await client.post(
            "/v1/chat", json={"message": str(i), "request_token": str(uuid4())}
        )
        events = parse_sse_events(response.text)
        return next(e["data"]["threadId"] for e in events if e["type"] == "data-thread")

    async def keep(i: int) -> dict:
        response = await client.post(_ITEMS, json=_keep(passage | {"text": str(i)}))
        assert response.status_code == 201
        return response.json()

    for i in range(20):
        thread_id, item = await asyncio.gather(talk(i), keep(i))
        question, answer = (await client.get(f"/v1/threads/{thread_id}")).json()["messages"]
        assert question["content"] == str(i)
        assert answer["content"] == "テスト応答です。"
        assert (await client.get(_LIST)).json() == {"items": [item]}
        assert (await client.delete(f"{_ITEMS}/{item['id']}")).status_code == 204


async def test_時差で日が違っても一覧は残した時刻の新しい順で同じ所は増えない(
    client: AsyncClient, passage: dict, agent_app: FastAPI
) -> None:
    first = (await client.post(_ITEMS, json=_keep(passage, utc_offset_minutes=840))).json()
    other = _keep(passage | {"text": "別の文"}, utc_offset_minutes=-720)
    second = (await client.post(_ITEMS, json=other)).json()
    assert first["counted_on"] > second["counted_on"]
    repeated = await client.post(
        _ITEMS, json=_keep(passage, utc_offset_minutes=-720, replaces=second["id"])
    )
    assert repeated.status_code == 200
    assert repeated.json() == first
    assert (await client.get(_LIST)).json() == {"items": [second, first]}
    rows = agent_app.state.chat_conn.execute(
        "SELECT counted_on, kept_on FROM recall_items"
    ).fetchall()
    assert len(rows) == 2
    assert all(row["counted_on"] == row["kept_on"] for row in rows)


async def test_別の接続から同時に残しても一方は先に残った物を受け取る(
    client: AsyncClient,
    passage: dict,
    agent_settings: AgentSettings,
    index_conn: sqlite3.Connection,
) -> None:
    app = create_app(agent_settings, index_conn=index_conn, chat_engine=FakeChatEngine())
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://testserver") as other:
        responses = await asyncio.gather(
            client.post(_ITEMS, json=_keep(passage)),
            other.post(_ITEMS, json=_keep(passage | {"text": "別の文"})),
        )
        saved, conflict = sorted(responses, key=lambda r: r.status_code)
        assert (saved.status_code, conflict.status_code) == (201, 409)
        assert conflict.json()["current"] == saved.json()
        assert (await other.get(_LIST)).json() == {"items": [saved.json()]}
