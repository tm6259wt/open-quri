"""記録係が、頼みと返事を変えずに通し、量だけを残すことのテスト"""

import base64
import json
import threading
import time
from collections.abc import Iterator
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from io import BytesIO
from typing import Any

import httpx
import pytest
from PIL import Image
from recorder import Recorder, recording

USAGE = {
    "prompt_tokens": 1482,
    "completion_tokens": 246,
    "prompt_eval_duration": 4.25,
    "generation_duration": 2.33,
}


class _Ai(BaseHTTPRequestHandler):
    """oMLX と同じ形で、考えた分を含めて「hello world」と返す"""

    def do_POST(self) -> None:
        body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        self.server.keys.append(self.headers["Authorization"])  # type: ignore[attr-defined]
        self.server.openings.append(body["messages"][0]["content"])  # type: ignore[attr-defined]
        request = str(body["messages"][-1]["content"])
        if request.endswith("待たせて"):
            time.sleep(0.2)
        if request.endswith("断って"):
            self._send(400, "application/json", [b'{"error":"no"}'])
        elif body.get("stream"):
            events = [
                {"choices": [{"delta": {"reasoning_content": "hello"}}]},
                {"choices": [{"delta": {"content": " world"}}]},
                {"choices": [], "usage": USAGE},
            ]
            chunks = [f"data: {json.dumps(e, ensure_ascii=False)}\n\n".encode() for e in events]
            self._send(200, "text/event-stream", [*chunks, b"data: [DONE]\n\n"])
        else:
            message = {"reasoning_content": "hello", "content": " world"}
            reply = {"choices": [{"message": message}], "usage": USAGE}
            # 時間のかかる返事では、接続を保つために空白が先に届く
            waiting = b"   "
            self._send(200, "application/json", [waiting, json.dumps(reply).encode()])

    def _send(self, status: int, content_type: str, chunks: list[bytes]) -> None:
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(sum(map(len, chunks))))
        self.end_headers()
        for chunk in chunks:
            self.wfile.write(chunk)

    def log_message(self, *_args: object) -> None:
        pass


@pytest.fixture
def ai() -> Iterator[ThreadingHTTPServer]:
    server = ThreadingHTTPServer(("127.0.0.1", 0), _Ai)
    server.keys, server.openings = [], []  # type: ignore[attr-defined]
    threading.Thread(target=server.serve_forever, args=(0.01,), daemon=True).start()
    yield server
    server.shutdown()


@pytest.fixture
def recorder(ai: ThreadingHTTPServer) -> Iterator[Recorder]:
    with recording(f"http://127.0.0.1:{ai.server_port}/v1") as running:
        yield running


def _say(
    recorder: Recorder, *messages: dict[str, Any], seconds: float = 5, **more: Any
) -> httpx.Response:
    return httpx.post(
        f"{recorder.url}/chat/completions",
        json={"model": "m", "messages": messages, **more},
        headers={"Authorization": "Bearer secret-key"},
        timeout=seconds,
    )


def _picture(width: int, height: int) -> dict[str, Any]:
    with BytesIO() as file:
        Image.new("RGB", (width, height)).save(file, "PNG")
        data = base64.b64encode(file.getvalue()).decode()
    return {"type": "image_url", "image_url": {"url": f"data:image/png;base64,{data}"}}


class TestRecorder:
    @pytest.mark.parametrize("stream", [True, False])
    def test_返事を変えずに通しAIの側の量とOpenAIの数え方の量を残す(
        self, recorder: Recorder, ai: ThreadingHTTPServer, stream: bool
    ) -> None:
        with recorder.capture() as calls:
            reply = _say(recorder, {"role": "user", "content": "hello world"}, stream=stream)

        assert reply.status_code == 200
        assert " world" in reply.text
        assert ai.keys == ["Bearer secret-key"]  # type: ignore[attr-defined]
        (call,) = calls
        assert (call.input_tokens, call.output_tokens) == (1482, 246)
        assert (call.reading_seconds, call.writing_seconds) == (4.25, 2.33)
        assert call.text_tokens == 2
        assert call.reply_tokens == 2
        assert not call.failed

    def test_絵は大きさだけを残す(self, recorder: Recorder) -> None:
        with recorder.capture() as calls:
            _say(recorder, {"role": "user", "content": [_picture(64, 32), _text("hello")]})

        assert calls[0].images == ((64, 32),)
        assert calls[0].text_tokens == 1

    def test_道具の説明と道具への頼みも文として数える(self, recorder: Recorder) -> None:
        tool = {"type": "function", "function": {"name": "search"}}
        asked = {"id": "1", "type": "function", "function": {"name": "search", "arguments": "{}"}}
        with recorder.capture() as calls:
            _say(recorder, {"role": "user", "content": "hello"})
            _say(recorder, {"role": "user", "content": "hello"}, tools=[tool])
            _say(recorder, {"role": "assistant", "content": None, "tool_calls": [asked]})

        assert calls[1].text_tokens > calls[0].text_tokens
        assert calls[2].text_tokens > 0

    def test_同じ質問の前の頼みを終わりまで含んでいれば使い回せる分として残す(
        self, recorder: Recorder
    ) -> None:
        opening = {"role": "user", "content": [_picture(64, 32), _text("hello world")]}
        with recorder.capture() as calls:
            _say(recorder, opening)
            _say(recorder, opening, {"role": "assistant", "content": "again"})
            _say(recorder, {"role": "user", "content": "other"}, opening)

        assert [(c.repeated_text_tokens, c.repeated_images) for c in calls] == [
            (0, 0),
            (2, 1),
            (0, 0),
        ]

    @pytest.mark.parametrize(
        "ending",
        [
            pytest.param(["check"], id="終わりの言葉だけが違う"),
            pytest.param(["write", "again"], id="終わりの発言に文を足した"),
        ],
    )
    def test_前の頼みを終わりの発言まで含まなければ使い回せる分に数えない(
        self, recorder: Recorder, ending: list[str]
    ) -> None:
        opening = {"role": "user", "content": [_picture(64, 32), _text("hello world")]}
        with recorder.capture() as calls:
            _say(recorder, opening, {"role": "user", "content": [_text("write")]})
            _say(recorder, opening, {"role": "user", "content": [_text(part) for part in ending]})

        assert (calls[1].repeated_text_tokens, calls[1].repeated_images) == (0, 0)

    def test_断られた頼みは次の頼みの使い回せる分にならない(self, recorder: Recorder) -> None:
        refused = {"role": "user", "content": "断って"}
        with recorder.capture() as calls:
            _say(recorder, refused)
            _say(recorder, refused, {"role": "user", "content": "hello world"})

        assert calls[0].failed
        assert calls[1].repeated_text_tokens == 0

    def test_別の質問の呼び出しとは比べない(self, recorder: Recorder) -> None:
        for _ in range(2):
            with recorder.capture() as calls:
                _say(recorder, {"role": "user", "content": "hello world"})

        assert calls[0].repeated_text_tokens == 0

    def test_前の測定を覚えているAIにも初めて聞く頼みになるよう測定ごとに違う印を付ける(
        self, ai: ThreadingHTTPServer
    ) -> None:
        texts = {"role": "system", "content": "hello world"}
        parts = {"role": "user", "content": [_picture(64, 32), _text("hello world")]}
        for _ in range(2):
            with recording(f"http://127.0.0.1:{ai.server_port}/v1") as recorder:
                with recorder.capture() as calls:
                    _say(recorder, texts)
                    _say(recorder, texts)
                    _say(recorder, parts)

        one, same, in_parts, other, *_ = ai.openings  # type: ignore[attr-defined]
        assert one.endswith("hello world")
        assert one == same
        assert one != other
        assert one == in_parts[0]["text"] + "hello world"
        assert in_parts[1:] == parts["content"]
        # 印はアプリの頼みではないので、費用の元になる量には入れない
        assert [call.text_tokens for call in calls] == [2, 2, 2]

    def test_断られた呼び出しは失敗として残す(self, recorder: Recorder) -> None:
        with recorder.capture() as calls:
            reply = _say(recorder, {"role": "user", "content": "断って"})

        assert reply.status_code == 400
        assert calls[0].failed

    def test_返事を待たずに切られても記録を終える(self, recorder: Recorder) -> None:
        with recorder.capture() as calls, pytest.raises(httpx.ReadTimeout):
            _say(recorder, {"role": "user", "content": "待たせて"}, seconds=0.05)

        assert len(calls) == 1

    def test_AIにつながらなければ失敗として残す(self) -> None:
        with recording("http://127.0.0.1:9/v1") as recorder, recorder.capture() as calls:
            reply = _say(recorder, {"role": "user", "content": "hello"})

        assert reply.status_code == 502
        assert calls[0].failed


def _text(text: str) -> dict[str, Any]:
    return {"type": "text", "text": text}
