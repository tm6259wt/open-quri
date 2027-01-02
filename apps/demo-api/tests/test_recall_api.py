import asyncio
import json
import sqlite3
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from datetime import datetime
from pathlib import Path
from uuid import uuid4

import pytest
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient
from quri_chat_core.application.chat_engine_event import TextDelta
from quri_chat_core.domain.value_objects.recall_question import RecallQuestion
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
async def test_無効なら設定に出ず六つの操作もできない(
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
        path = f"{_ITEMS}/{uuid4()}"
        assert (await client.post(f"{path}/restore")).status_code == 404
        assert (
            await client.post(f"{path}/rewrite", json={"utc_offset_minutes": 0})
        ).status_code == 404
        assert (await client.put(f"{path}/seen")).status_code == 404


async def test_不明な記録にはどの操作もできない(client: AsyncClient) -> None:
    path = f"{_ITEMS}/{uuid4()}"
    assert (await client.delete(path)).status_code == 404
    assert (await client.post(f"{path}/restore")).status_code == 404
    assert (await client.post(f"{path}/rewrite", json={"utc_offset_minutes": 0})).status_code == 404
    assert (await client.put(f"{path}/seen")).status_code == 404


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


async def test_消した問いは見た印も日付も回数も消す前のまま戻る(
    client: AsyncClient, passage: dict, agent_app: FastAPI
) -> None:
    item = (await client.post(_ITEMS, json=_keep(passage))).json()
    path = f"{_ITEMS}/{item['id']}"
    db = agent_app.state.chat_conn
    with db:
        db.execute(
            """UPDATE recall_items SET question='なぜ',answer='理由',writing=NULL,
                      due_on='2027-01-09',not_yet=2 WHERE id=?""",
            (item["id"],),
        )
    ready = item | {
        "status": "scheduled",
        "question": {"question": "なぜ", "answer": "理由"},
        "due_on": "2027-01-09",
        "seen": False,
    }
    assert (await client.get(_LIST)).json()["items"] == [ready]
    for _ in range(2):
        assert (await client.put(f"{path}/seen")).status_code == 204
    assert (await client.get(_LIST)).json()["items"] == [ready | {"seen": True}]
    assert (await client.post(f"{path}/rewrite", json={"utc_offset_minutes": 0})).status_code == 409
    assert (await client.delete(path)).status_code == 204
    assert (await client.post(f"{path}/restore")).json() == ready | {"seen": True}
    assert db.execute("SELECT not_yet FROM recall_items").fetchone()[0] == 2
    assert (await client.post(f"{path}/restore")).status_code == 409


async def _ask(client: AsyncClient, focus: dict, text: str, **options: object) -> dict:
    response = await client.post(
        "/v1/chat", json={"message": text, "focus": focus, "request_token": str(uuid4()), **options}
    )
    events = parse_sse_events(response.text)
    thread = next(e["data"]["threadId"] for e in events if e["type"] == "data-thread")
    answer = (await client.get(f"/v1/threads/{thread}")).json()["messages"][-1]
    return answer | {"thread": thread}


async def test_残した説明の前後だけ開いていた枝から拾う(
    client: AsyncClient, passage: dict, agent_app: FastAPI
) -> None:
    first = await _ask(client, passage, "最初")
    thread = first["thread"]
    await _ask(client, passage | {"text": "別"}, "ほかの話", thread_id=thread)
    kept = await _ask(client, passage, "残す", thread_id=thread)
    await client.post(_ITEMS, json=_explanation(kept["id"]))
    before = await _ask(client, passage, "書き直す前", thread_id=thread)
    latest = await _ask(
        client,
        passage,
        "書き直した後",
        thread_id=thread,
        parent={"type": "sequence", "sequence_id": kept["sequence_id"]},
    )
    await _ask(client, passage, "別の枝", thread_id=thread, parent={"type": "root"})
    db = agent_app.state.chat_conn
    with db:
        db.execute(
            "INSERT INTO passage_questions SELECT id,'問い' FROM messages WHERE external_id=?",
            (kept["id"],),
        )
    [saved] = await agent_app.state.recall.active()
    talks, until = await agent_app.state.thread_repo.get_recall_talks(
        saved.focus, saved.explanation_id
    )
    assert [t.question for t in talks] == ["最初", "残す", "書き直した後"]
    assert all(t.explanation == "テスト応答です。" for t in talks)
    assert until == datetime.fromisoformat(latest["sent_at"])
    response = await client.put(f"/v1/threads/{thread}/sequences/{before['sequence_id']}/active")
    assert response.status_code == 204
    talks, until = await agent_app.state.thread_repo.get_recall_talks(
        saved.focus, saved.explanation_id
    )
    assert [t.question for t in talks] == ["最初", "残す", "書き直す前"]
    assert until == datetime.fromisoformat(before["sent_at"])


async def test_選んだ文は最新の説明がある会話から五往復を拾う(
    client: AsyncClient, passage: dict, agent_app: FastAPI
) -> None:
    await client.post(_ITEMS, json=_keep(passage))
    [saved] = await agent_app.state.recall.active()
    repo = agent_app.state.thread_repo
    assert await repo.get_recall_talks(saved.focus, None) == ([], None)
    first = await _ask(client, passage, "別の会話")
    thread = (await _ask(client, passage, "1"))["thread"]
    for i in range(2, 6):
        last = await _ask(client, passage, str(i), thread_id=thread)
    cut = await _ask(client, passage, "未回答", thread_id=first["thread"])
    db = agent_app.state.chat_conn
    with db:
        db.execute("DELETE FROM messages WHERE external_id=?", (cut["id"],))
    talks, until = await repo.get_recall_talks(saved.focus, None)
    assert [t.question for t in talks] == list("12345")
    assert until == datetime.fromisoformat(last["sent_at"])


class _Writer:
    def __init__(self) -> None:
        self.calls = asyncio.Queue()
        self.results = asyncio.Queue()
        self.stopped = asyncio.Event()

    async def write(self, **request):
        await self.calls.put(request)
        try:
            result = await self.results.get()
        except asyncio.CancelledError:
            self.stopped.set()
            raise
        if isinstance(result, Exception):
            raise result
        return result


@pytest.fixture
async def advance(monkeypatch: pytest.MonkeyPatch):
    loop = asyncio.get_running_loop()
    clock = loop.time
    offset = 0

    async def move(seconds: float) -> None:
        nonlocal offset
        offset += seconds
        await asyncio.sleep(0)

    monkeypatch.setattr(loop, "time", lambda: clock() + offset)
    return move


async def _result(client: AsyncClient) -> dict:
    async with asyncio.timeout(5):
        while True:
            [item] = (await client.get(_LIST)).json()["items"]
            if item["status"] != "writing":
                return item


class _TwoChats:
    def __init__(self) -> None:
        self.started = asyncio.Queue()
        self.fail = asyncio.Event()

    async def stream_response(self, message, *_args, **_kwargs):
        await self.started.put(message)
        yield TextDelta(content="ここまで")
        if message == "失敗":
            await self.fail.wait()
            raise RuntimeError
        await asyncio.Event().wait()


@asynccontextmanager
async def _running(
    settings: AgentSettings,
    index: sqlite3.Connection,
    writer: _Writer,
    *,
    engine: FakeChatEngine | _TwoChats | None = None,
    follow: _Writer | None = None,
) -> AsyncIterator[AsyncClient]:
    app = create_app(
        settings,
        index_conn=index,
        chat_engine=engine or FakeChatEngine(),
        recall_question_writer=writer,
        focus_question_writer=follow,
    )
    async with (
        app.router.lifespan_context(app),
        AsyncClient(transport=ASGITransport(app=app), base_url="http://testserver") as client,
    ):
        await asyncio.sleep(0)
        yield client


async def test_保存を待たせず作成時の言語と話を渡し再起動後も問いがある(
    agent_settings: AgentSettings, index_conn: sqlite3.Connection, passage: dict, advance
) -> None:
    writer = _Writer()
    async with _running(agent_settings, index_conn, writer) as client:
        saved = (await client.post(_ITEMS, json=_keep(passage))).json()
        answer = await _ask(client, passage, "続き")
        await client.patch("/v1/users/me/settings", json={"display_locale": "en"})
        assert writer.calls.empty()
        await advance(3)
        request = await asyncio.wait_for(writer.calls.get(), 3)
        assert request["language"] == "en"
        assert request["title"] == saved["title"]
        assert [t.question for t in request["talks"]] == ["続き"]
        assert max(request["view"].picture.width, request["view"].picture.height) == 1280
        await writer.results.put(RecallQuestion("問い", "答え", "ヒント"))
        ready = await _result(client)
        assert ready["question"] == {"question": "問い", "answer": "答え", "hint": "ヒント"}
        with sqlite3.connect(agent_settings.chat_db_path) as db:
            until = db.execute("SELECT talked_until FROM recall_items").fetchone()[0]
        assert datetime.fromisoformat(until) == datetime.fromisoformat(answer["sent_at"])
    async with _running(agent_settings, index_conn, writer) as client:
        assert (await client.get(_LIST)).json()["items"] == [ready]


async def test_作成中に説明を頼むと止まり続きの問いの後まで再開しない(
    agent_settings: AgentSettings, index_conn: sqlite3.Connection, passage: dict, advance
) -> None:
    writer = _Writer()
    follow = _Writer()
    async with _running(agent_settings, index_conn, writer, follow=follow) as client:
        await client.post(_ITEMS, json=_keep(passage))
        await advance(3)
        await asyncio.wait_for(writer.calls.get(), 2)
        answer = await _ask(client, passage, "理由は")
        await asyncio.wait_for(writer.stopped.wait(), 1)
        await advance(2)
        question = asyncio.create_task(client.post(f"/v1/messages/{answer['id']}/passage-question"))
        await asyncio.wait_for(follow.calls.get(), 2)
        await advance(4)
        assert writer.calls.empty()
        await follow.results.put("続き")
        assert (await question).status_code == 200
        await advance(2)
        assert writer.calls.empty()
        await advance(1)
        resumed = await asyncio.wait_for(writer.calls.get(), 2)
        assert [t.question for t in resumed["talks"]] == ["理由は"]


async def test_例外の文を記録せず失敗を知らせて再作成できる(
    agent_settings: AgentSettings,
    index_conn: sqlite3.Connection,
    passage: dict,
    advance,
    tmp_path: Path,
    caplog: pytest.LogCaptureFixture,
) -> None:
    trace = tmp_path / "recall.jsonl"
    settings = agent_settings.model_copy(update={"quri_trace": True, "quri_trace_file": str(trace)})
    writer = _Writer()
    async with _running(settings, index_conn, writer) as client:
        saved = (await client.post(_ITEMS, json=_keep(passage))).json()
        path = f"{_ITEMS}/{saved['id']}"
        assert (await client.put(f"{path}/seen")).status_code == 409
        assert (
            await client.post(f"{path}/rewrite", json={"utc_offset_minutes": 0})
        ).status_code == 409
        await writer.results.put(ValueError("載せてはいけない本文"))
        await advance(3)
        failed = await _result(client)
        assert failed == saved | {"status": "unwritten", "reason": "failed", "seen": False}
        assert "ValueError" in caplog.text and "載せてはいけない本文" not in caplog.text
        assert (await client.put(f"{path}/seen")).status_code == 204
        assert (await client.get(_LIST)).json()["items"] == [failed | {"seen": True}]
        assert (
            await client.post(f"{path}/rewrite", json={"utc_offset_minutes": 0})
        ).json() == saved
        await writer.results.put(None)
        assert await _result(client) == failed | {"reason": "nothing_to_ask"}
        assert (await client.post(_ITEMS, json=_keep(passage))).json() == saved
        await writer.results.put(RecallQuestion("新しい問い", "答え"))
        assert (await _result(client))["status"] == "scheduled"
    records = [json.loads(line) for line in trace.read_text().splitlines()]
    assert [r["outcome"] for r in records] == ["failed", "nothing_to_ask", "scheduled"]
    assert all(
        r["item_id"] == saved["id"] and r["page"] == 1 and r["talks"] == 0 and r["elapsed_s"] >= 0
        for r in records
    )
    assert "載せてはいけない本文" not in trace.read_text()


async def test_前の版の作成待ちは無効ならそのままで有効なら古い順に再開する(
    agent_settings: AgentSettings, index_conn: sqlite3.Connection, passage: dict, advance
) -> None:
    fixtures = Path(__file__).with_name("fixtures")
    db = sqlite3.connect(agent_settings.chat_db_path)
    with db:
        db.executescript((fixtures / "chat_1be071be.sql").read_text())
        db.executescript((fixtures / "recall_b8a47f67.sql").read_text())
        for day, text in [("2026-12-02", "後"), ("2026-12-01", "先")]:
            db.execute(
                """INSERT INTO recall_items(id,focus,title,created_at,counted_on,kept_on,writing)
                         VALUES (?,?,'本',?,?,?,'waiting')""",
                (
                    str(uuid4()),
                    json.dumps(passage | {"text": text}, ensure_ascii=False, separators=(",", ":")),
                    day + "T12:00Z",
                    day,
                    day,
                ),
            )
    writer = _Writer()
    disabled = agent_settings.model_copy(update={"recall_enabled": False})
    async with _running(disabled, index_conn, writer) as client:
        await advance(4)
        assert (await client.get(_LIST)).status_code == 404
        assert writer.calls.empty()
        assert (
            db.execute("SELECT count(*) FROM recall_items WHERE writing='waiting'").fetchone()[0]
            == 2
        )
    db.close()

    async with _running(agent_settings, index_conn, writer) as client:
        await advance(3)
        assert (await asyncio.wait_for(writer.calls.get(), 3))["view"].passage.text == "先"
        assert writer.calls.empty()
    assert writer.stopped.is_set()

    async with _running(agent_settings, index_conn, writer) as client:
        await advance(3)
        assert (await asyncio.wait_for(writer.calls.get(), 3))["view"].passage.text == "先"
        await writer.results.put(RecallQuestion("問い", "答え"))
        assert (await asyncio.wait_for(writer.calls.get(), 3))["view"].passage.text == "後"
        later, first = (await client.get(_LIST)).json()["items"]
        assert first["due_on"] == "2026-12-03"
        assert later["status"] == "writing"


async def test_入れ替えるたびに中断して失敗なら最初の問いが戻る(
    agent_settings: AgentSettings, index_conn: sqlite3.Connection, passage: dict, advance
) -> None:
    writer = _Writer()
    async with _running(agent_settings, index_conn, writer) as client:
        first = (await client.post(_ITEMS, json=_keep(passage))).json()
        await advance(3)
        await asyncio.wait_for(writer.calls.get(), 3)
        await writer.results.put(RecallQuestion("問い", "答え"))
        ready = await _result(client)
        await client.put(f"{_ITEMS}/{first['id']}/seen")
        current = first
        for text in ("次", "その次"):
            current = (
                await client.post(
                    _ITEMS, json=_keep(passage | {"text": text}, replaces=current["id"])
                )
            ).json()
            assert (await asyncio.wait_for(writer.calls.get(), 3))["view"].passage.text == text
        assert writer.stopped.is_set()
        await writer.results.put(None)
        assert await _result(client) == ready | {"new_question": "nothing_to_ask"}
        writer.stopped.clear()
        other = (
            await client.post(_ITEMS, json=_keep(passage | {"text": "別"}, replaces=first["id"]))
        ).json()
        await asyncio.wait_for(writer.calls.get(), 3)
        path = f"{_ITEMS}/{other['id']}"
        assert (await client.delete(path)).status_code == 204
        await asyncio.wait_for(writer.stopped.wait(), 3)
        assert (await client.post(f"{path}/restore")).status_code == 409
        assert await _result(client) == ready


@pytest.mark.parametrize("same_place", [True, False])
async def test_同じ所か日が埋まったら消した問いを戻せない(
    client: AsyncClient, passage: dict, agent_app: FastAPI, same_place: bool
) -> None:
    first = (await client.post(_ITEMS, json=_keep(passage, utc_offset_minutes=840))).json()
    db = agent_app.state.chat_conn
    with db:
        db.execute(
            "UPDATE recall_items SET question='前',answer='答',writing=NULL,due_on='2027-01-09'"
        )
    path = f"{_ITEMS}/{first['id']}"
    await client.delete(path)
    new = (
        _keep(passage, utc_offset_minutes=-720)
        if same_place
        else _keep(passage | {"text": "別"}, utc_offset_minutes=840)
    )
    kept = (await client.post(_ITEMS, json=new)).json()
    assert (await client.post(f"{path}/restore")).status_code == 409
    assert (await client.get(_LIST)).json()["items"] == [kept]


async def test_残した後で教材が消えても作成失敗になり次の所を作れる(
    agent_settings: AgentSettings,
    index_conn: sqlite3.Connection,
    passage: dict,
    advance,
    materials_dir: Path,
) -> None:
    writer = _Writer()
    async with _running(agent_settings, index_conn, writer) as client:
        await client.post(_ITEMS, json=_keep(passage))
        pdf = materials_dir / "book.pdf"
        saved = pdf.rename(materials_dir / "moved.pdf")
        await advance(3)
        assert (await _result(client))["reason"] == "failed"
        assert writer.calls.empty()
        saved.rename(pdf)
        assert (await client.post(_ITEMS, json=_keep(passage | {"text": "次"}))).status_code == 201
        assert (await asyncio.wait_for(writer.calls.get(), 3))["view"].passage.text == "次"


async def test_並行する説明の片方が切れてもう片方が失敗した後で再開する(
    agent_settings: AgentSettings, index_conn: sqlite3.Connection, passage: dict, advance
) -> None:
    writer = _Writer()
    engine = _TwoChats()
    async with _running(agent_settings, index_conn, writer, engine=engine) as client:
        await client.post(_ITEMS, json=_keep(passage))
        await advance(3)
        await asyncio.wait_for(writer.calls.get(), 3)
        cut, failed = [
            asyncio.create_task(
                client.post("/v1/chat", json={"message": text, "request_token": str(uuid4())})
            )
            for text in ("切断", "失敗")
        ]
        assert {await asyncio.wait_for(engine.started.get(), 3) for _ in range(2)} == {
            "切断",
            "失敗",
        }
        await asyncio.wait_for(writer.stopped.wait(), 3)
        cut.cancel()
        with pytest.raises(asyncio.CancelledError):
            await cut
        await advance(4)
        assert writer.calls.empty()
        engine.fail.set()
        assert "error" in (await failed).text
        await advance(2)
        assert writer.calls.empty()
        await advance(1)
        assert (await asyncio.wait_for(writer.calls.get(), 3))["view"].passage.text == passage[
            "text"
        ]


@pytest.mark.parametrize("by_place", [False, True])
async def test_別の接続で失敗が確定して頼み直したら最初の作成を止める(
    agent_settings: AgentSettings,
    index_conn: sqlite3.Connection,
    passage: dict,
    advance,
    by_place: bool,
) -> None:
    writer = _Writer()
    async with _running(agent_settings, index_conn, writer) as client:
        saved = (await client.post(_ITEMS, json=_keep(passage))).json()
        await advance(3)
        await asyncio.wait_for(writer.calls.get(), 3)
        assert (await client.post(_ITEMS, json=_keep(passage))).json() == saved
        assert not writer.stopped.is_set()
        with sqlite3.connect(agent_settings.chat_db_path) as db:
            db.execute("UPDATE recall_items SET writing='failed' WHERE id=?", (saved["id"],))
        if by_place:
            response = await client.post(_ITEMS, json=_keep(passage))
        else:
            response = await client.post(
                f"{_ITEMS}/{saved['id']}/rewrite", json={"utc_offset_minutes": 0}
            )
        assert response.json() == saved
        await asyncio.wait_for(writer.stopped.wait(), 1)
        await asyncio.wait_for(writer.calls.get(), 3)
        await writer.results.put(RecallQuestion("頼み直した問い", "答え"))
        assert (await _result(client))["question"]["question"] == "頼み直した問い"


async def test_作れなかった所を別の説明から残し直すとその説明の話から作る(
    agent_settings: AgentSettings, index_conn: sqlite3.Connection, passage: dict, advance
) -> None:
    writer = _Writer()
    async with _running(agent_settings, index_conn, writer) as client:
        before = await _ask(client, passage, "書き直す前")
        saved = (await client.post(_ITEMS, json=_explanation(before["id"]))).json()
        await writer.results.put(None)
        await advance(3)
        await _result(client)
        assert [t.question for t in writer.calls.get_nowait()["talks"]] == ["書き直す前"]
        after = await _ask(
            client, passage, "書き直した後", thread_id=before["thread"], parent={"type": "root"}
        )
        again = (await client.post(_ITEMS, json=_explanation(after["id"]))).json()
        assert again["id"] == saved["id"]
        await advance(3)
        request = await asyncio.wait_for(writer.calls.get(), 3)
        assert [t.question for t in request["talks"]] == ["書き直した後"]


async def test_選んだ文から残すと閉じている枝の話を渡さない(
    client: AsyncClient, passage: dict, agent_app: FastAPI
) -> None:
    opened = await _ask(client, passage, "開いている枝")
    thread = opened["thread"]
    await _ask(client, passage, "閉じている枝", thread_id=thread, parent={"type": "root"})
    response = await client.put(f"/v1/threads/{thread}/sequences/{opened['sequence_id']}/active")
    assert response.status_code == 204
    await client.post(_ITEMS, json=_keep(passage))
    [saved] = await agent_app.state.recall.active()
    talks, _ = await agent_app.state.thread_repo.get_recall_talks(saved.focus, None)
    assert [t.question for t in talks] == ["開いている枝"]


@pytest.mark.parametrize("text", ["選んだ文", "別の文"])
async def test_同じ所か日にあるのが作れなかった所だけなら消した問いを戻せる(
    agent_settings: AgentSettings,
    index_conn: sqlite3.Connection,
    passage: dict,
    advance,
    text: str,
) -> None:
    writer = _Writer()
    async with _running(agent_settings, index_conn, writer) as client:
        first = (await client.post(_ITEMS, json=_keep(passage))).json()
        await writer.results.put(RecallQuestion("問い", "答え"))
        await advance(3)
        ready = await _result(client)
        path = f"{_ITEMS}/{first['id']}"
        await client.delete(path)
        await client.post(_ITEMS, json=_keep(passage | {"text": text}))
        await writer.results.put(None)
        assert (await _result(client))["status"] == "unwritten"
        restored = await client.post(f"{path}/restore")
        assert restored.status_code == 200
        assert (await client.get(_LIST)).json()["items"] == [ready]
