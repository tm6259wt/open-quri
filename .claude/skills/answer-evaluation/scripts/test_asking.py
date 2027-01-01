"""2 つの版に同じことを聞いて、返事と時間を残す所のテスト"""

import json
import threading
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

import pytest
from asking import Version, ask_all, listen
from questions import Passage, Questions, Value
from records import Call, read_answers

QUESTIONS = Questions(
    name="lru",
    index="lru.sqlite",
    materials="materials",
    course="computing",
    lecture="cache",
    passages=(
        Passage("p1", 1, "古い物を捨てる", ("a",), quiz=True),
        Passage("p2", 2, "D が届く", ("b",)),
    ),
    values=(Value("v1", 2, "B は何分前ですか。", "20 分前"),),
)


class _DemoApi(BaseHTTPRequestHandler):
    """demo-api と同じ道で答える。focus を受け取れる版と、受け取れない版になれる"""

    def do_GET(self) -> None:
        if self.path == "/openapi.json":
            new = self.server.new  # type: ignore[attr-defined]
            fields = {"message": {}, "location": {}} | ({"focus": {}} if new else {})
            paths = {"/v1/messages/{message_id}/passage-question": {}} if new else {}
            self._json({"paths": paths, "components": _schemas(fields)})
        elif self.path == "/v1/courses/computing/lectures/cache/materials":
            self._json([{"id": "material-1"}])

    def do_POST(self) -> None:
        asked = self.rfile.read(int(self.headers["Content-Length"] or 0))
        self.server.asked.append((self.path, asked and json.loads(asked)))  # type: ignore[attr-defined]
        if self.path == "/v1/chat":
            self._send("text/event-stream", self.server.events())  # type: ignore[attr-defined]
        elif self.path == "/v1/messages/message-1/passage-question":
            self._json({"text": "E が来たら何を捨てますか。"})

    def _json(self, body: object) -> None:
        self._send("application/json", json.dumps(body, ensure_ascii=False))

    def _send(self, content_type: str, body: str) -> None:
        self.send_response(200)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body.encode())))
        self.end_headers()
        self.wfile.write(body.encode())

    def log_message(self, *_args: object) -> None:
        pass


def _schemas(fields: dict[str, Any]) -> dict[str, Any]:
    return {"schemas": {"ChatRequest": {"properties": fields}}}


def _stream(*events: dict[str, Any]) -> str:
    lines = [f"data: {json.dumps(event, ensure_ascii=False)}\n\n" for event in events]
    return "".join([*lines, "data: [DONE]\n\n"])


def _explained() -> str:
    return _stream(
        {"type": "start", "messageId": "message-1"},
        {"type": "text-delta", "delta": "説明"},
        {"type": "finish"},
    )


@pytest.fixture
def start() -> Iterator[Callable[..., Any]]:
    servers = []

    def run(*, new: bool, events: Callable[[], str] = _explained) -> Any:
        server = ThreadingHTTPServer(("127.0.0.1", 0), _DemoApi)
        server.new, server.events, server.asked = new, events, []  # type: ignore[attr-defined]
        threading.Thread(target=server.serve_forever, args=(0.01,), daemon=True).start()
        servers.append(server)
        return server

    yield run
    for server in servers:
        server.shutdown()


class _Recorder:
    """呼び出しを記録しない記録係"""

    @contextmanager
    def capture(self) -> Iterator[list[Call]]:
        yield []


def _connect(server: Any) -> Version:
    return Version.connect(f"http://127.0.0.1:{server.server_port}", QUESTIONS)


class TestListen:
    def test_本文は最後に検索した後の最初の字から数える(self) -> None:
        heard = _listen(
            (0.1, {"type": "start", "messageId": "m"}),
            (1.5, {"type": "text-delta", "delta": "資料で確認します。"}),
            (2.0, {"type": "tool-input-available"}),
            (9.0, {"type": "text-delta", "delta": "つまり"}),
            (9.5, {"type": "text-delta", "delta": "こうです。"}),
            (10.0, {"type": "finish"}),
        )

        assert (heard.first_seconds, heard.body_seconds, heard.seconds) == (1.5, 9.0, 10.0)
        assert heard.searches == 1
        assert heard.reply == "資料で確認します。つまりこうです。"
        assert (heard.message_id, heard.error) == ("m", None)

    def test_途中で失敗した返事は理由を残す(self) -> None:
        heard = _listen((3.0, {"type": "error", "errorText": "回答できませんでした"}))

        assert heard.error == "回答できませんでした"
        assert heard.body_seconds is None


def _listen(*events: tuple[float, dict[str, Any]]) -> Any:
    now = 0.0

    def play() -> Iterator[dict[str, Any]]:
        nonlocal now
        for now, event in events:  # noqa: B007
            yield event

    return listen(play(), lambda: now)


class TestAskAll:
    def test_その版が受け取れる形で聞く(self, start: Callable[..., Any], tmp_path: Path) -> None:
        old, new = start(new=False), start(new=True)

        _ask(old, new, tmp_path)

        old_bodies = [body for path, body in old.asked if path == "/v1/chat"]
        new_bodies = [body for path, body in new.asked if path == "/v1/chat"]
        assert old_bodies[0]["message"] == "「古い物を捨てる」の意味が分からないです。"
        assert "focus" not in old_bodies[0]
        assert new_bodies[0]["message"] == "この文の意味が分からないです。"
        assert new_bodies[0]["focus"] == {
            "type": "material_passage",
            "material_id": "material-1",
            "page_number": 1,
            "text": "古い物を捨てる",
        }
        for bodies in (old_bodies, new_bodies):
            assert bodies[2]["message"] == "2 ページについて質問です。B は何分前ですか。"
            assert bodies[2]["location"]["segments"][-1] == {
                "type": "material",
                "id": "material-1",
                "page_number": 2,
            }

    def test_前と後を1件ずつ交互に入れ替え問いは作れる版だけに作らせる(
        self, start: Callable[..., Any], tmp_path: Path
    ) -> None:
        _ask(start(new=False), start(new=True), tmp_path)

        assert [(a.side, a.kind, a.name) for a in read_answers(tmp_path / "answers.jsonl")] == [
            ("before", "passage", "p1"),
            ("after", "passage", "p1"),
            ("after", "quiz", "p1"),
            ("after", "passage", "p2"),
            ("before", "passage", "p2"),
            ("before", "value", "v1"),
            ("after", "value", "v1"),
        ]

    def test_続きから始め失敗した質問だけを聞き直す(
        self, start: Callable[..., Any], tmp_path: Path
    ) -> None:
        broken = _stream({"type": "error", "errorText": "回答できませんでした"})
        _ask(start(new=False), start(new=True, events=lambda: broken), tmp_path)

        old, new = start(new=False), start(new=True)
        _ask(old, new, tmp_path)

        assert old.asked == []
        assert len([path for path, _ in new.asked if path == "/v1/chat"]) == 3
        assert all(a.heard.error is None for a in read_answers(tmp_path / "answers.jsonl"))


def _ask(before: Any, after: Any, folder: Path) -> None:
    versions = {"before": _connect(before), "after": _connect(after)}
    ask_all(QUESTIONS, versions, _Recorder(), folder / "answers.jsonl", wait=lambda: None)
