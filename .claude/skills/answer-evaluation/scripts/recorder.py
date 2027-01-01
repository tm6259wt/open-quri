"""AI の前に立つ記録係。頼みと返事を通し、呼び出しごとの量と時間だけを残す

頼みの先頭には、測定ごとに違う印を付ける。手元の AI は前に読んだ頼みを覚えていて、同じ質問で測り直すと
読む時間がなくなり、速くなったように見えるため。同じ測定の中では、ふだんと同じように覚えていてもらう。

量は、AI が返した数のほかに、OpenAI の数え方でも数える。手元の AI で測った量から、OpenAI を使ったときの
費用を見積もるため。待ち時間に響かないように、数えるのは質問が終わってからにする。
"""

import base64
import json
import threading
import time
from collections.abc import AsyncIterator, Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from datetime import datetime
from io import BytesIO
from itertools import chain
from typing import Any

import httpx
import tiktoken
import uvicorn
from PIL import Image
from records import Call
from starlette.requests import Request
from starlette.responses import Response, StreamingResponse
from starlette.types import Receive, Scope, Send

_ENCODING = tiktoken.get_encoding("o200k_base")
_NOT_FORWARDED = {"host", "content-length", "accept-encoding"}
_Part = dict[str, Any]


@dataclass(frozen=True)
class _Exchange:
    asked: bytes
    replied: bytes
    status: int
    finished: bool


class Recorder:
    """AI への呼び出しを中継する ASGI アプリ。url を AI の接続先の代わりに渡す"""

    def __init__(self, upstream: str) -> None:
        self.url = ""
        self._mark = f"[{datetime.now().isoformat()}]\n"
        self._upstream = upstream.rstrip("/")
        self._client = httpx.AsyncClient(timeout=httpx.Timeout(600, connect=10))
        self._live = 0
        self._exchanges: list[_Exchange] = []

    @contextmanager
    def capture(self) -> Iterator[list[Call]]:
        """この間の呼び出しを記録する。リストには、全部の呼び出しが終わってから入る"""
        self._exchanges = []
        calls: list[Call] = []
        yield calls
        while self._live:
            time.sleep(0.05)
        calls += _count(self._exchanges)

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        request = Request(scope, receive)
        asked = await request.body()
        path = request.url.path.removeprefix("/v1")
        is_chat = path == "/chat/completions"
        headers = {k: v for k, v in request.headers.items() if k not in _NOT_FORWARDED}
        replied, status, finished = b"", None, False
        self._live += 1
        try:
            sent = _marked(asked, self._mark) if is_chat else asked
            async with self._client.stream(
                request.method, self._upstream + path, content=sent, headers=headers
            ) as reply:
                status = reply.status_code

                async def relay() -> AsyncIterator[bytes]:
                    nonlocal replied, finished
                    async for chunk in reply.aiter_bytes():
                        replied += chunk
                        yield chunk
                    finished = True

                kind = {k: v for k, v in reply.headers.items() if k == "content-type"}
                await StreamingResponse(relay(), status, kind)(scope, receive, send)
        except httpx.TransportError:
            if status is not None:
                raise
            await Response(status_code=502)(scope, receive, send)
        finally:
            if is_chat:
                self._exchanges.append(_Exchange(asked, replied, status or 502, finished))
            self._live -= 1


@contextmanager
def recording(upstream: str) -> Iterator[Recorder]:
    """記録係を、空いている番号で動かす"""
    recorder = Recorder(upstream)
    server = uvicorn.Server(
        uvicorn.Config(recorder, port=0, lifespan="off", ws="none", log_level="critical")
    )
    thread = threading.Thread(target=server.run, daemon=True)
    thread.start()
    while not server.started:
        time.sleep(0.01)
    port = server.servers[0].sockets[0].getsockname()[1]
    recorder.url = f"http://127.0.0.1:{port}/v1"
    try:
        yield recorder
    finally:
        server.should_exit = True
        thread.join()


def _marked(asked: bytes, mark: str) -> bytes:
    body = json.loads(asked)
    first = body["messages"][0]
    content = first["content"] or ""
    first["content"] = [_text(mark), *content] if isinstance(content, list) else mark + content
    return json.dumps(body).encode()


def _count(exchanges: list[_Exchange]) -> list[Call]:
    calls: list[Call] = []
    earlier: list[list[list[_Part]]] = []
    for exchange in exchanges:
        body = json.loads(exchange.asked)
        messages = _messages(body)
        # OpenAI の既定も oMLX も頼みの終わりで覚えるので、途中まで同じでも使い回せない
        known = max((len(b) for b in earlier if messages[: len(b)] == b), default=0)
        parts, repeated = list(chain(*messages)), list(chain(*messages[:known]))
        complete = exchange.status == 200 and exchange.finished
        if complete:
            earlier.append(messages)
        reply, usage = _read_reply(exchange.replied, body.get("stream")) if complete else ("", {})
        calls.append(
            Call(
                status=exchange.status,
                finished=exchange.finished,
                input_tokens=usage.get("prompt_tokens"),
                output_tokens=usage.get("completion_tokens"),
                reading_seconds=usage.get("prompt_eval_duration"),
                writing_seconds=usage.get("generation_duration"),
                text_tokens=_text_tokens(parts),
                images=_images(parts),
                reply_tokens=_tokens(reply),
                repeated_text_tokens=_text_tokens(repeated),
                repeated_images=len(_images(repeated)),
            )
        )
    return calls


def _messages(body: dict[str, Any]) -> list[list[_Part]]:
    """AI に渡した物を、道具の一覧、発言の順に並べる。考えた文は、OpenAI では次の頼みに入らないので含めない"""
    messages = [[_text(tool["function"]) for tool in body.get("tools") or []]]
    for message in body["messages"]:
        content = message.get("content") or []
        said = content if isinstance(content, list) else [_text(content)]
        messages.append(
            said + [_text(call["function"]) for call in message.get("tool_calls") or []]
        )
    return messages


def _text(content: str | dict[str, Any]) -> _Part:
    text = content if isinstance(content, str) else json.dumps(content, ensure_ascii=False)
    return {"type": "text", "text": text}


def _tokens(text: str) -> int:
    return len(_ENCODING.encode(text, disallowed_special=()))


def _text_tokens(parts: list[_Part]) -> int:
    return sum(_tokens(part["text"]) for part in parts if part["type"] == "text")


def _images(parts: list[_Part]) -> tuple[tuple[int, int], ...]:
    urls = [part["image_url"]["url"] for part in parts if part["type"] == "image_url"]
    return tuple(Image.open(BytesIO(base64.b64decode(url.split(",", 1)[1]))).size for url in urls)


def _read_reply(raw: bytes, stream: bool | None) -> tuple[str, dict[str, Any]]:
    """書いた文（考えた分と、道具への頼みも含む）と、AI が数えた使用量"""
    lines = raw.decode().splitlines()
    pieces = [line.removeprefix("data: ") for line in lines if line.startswith("data: {")]
    written: list[str] = []
    usage: dict[str, Any] = {}
    for event in map(json.loads, pieces if stream else [raw]):
        usage = event.get("usage") or usage
        for choice in event.get("choices") or []:
            message = choice.get("delta") or choice.get("message") or {}
            written += [message.get("reasoning_content") or "", message.get("content") or ""]
            written += [
                call["function"].get("arguments") or "" for call in message.get("tool_calls") or []
            ]
    return "".join(written), usage
