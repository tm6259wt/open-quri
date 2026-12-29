"""oMLX の HTTP 通信だけを差し替え、教材検索から回答の配信までを確かめる。"""

import json
import re
from pathlib import Path
from typing import Never

import httpx
import httpx2
import pytest

from src.config import AgentSettings
from src.infrastructure.embeddings import OMLX_EMBEDDING_MODEL
from src.infrastructure.index_builder import build_index
from src.main import create_app
from tests.conftest import FakeEmbedder, parse_sse_events

_MODEL = "Muse-Glimmer-1.5-30B-MLX-4bit"
_QUESTION = "パーセプトロン"
_CHAT = "/v1/chat/completions"
_EMBED = "/v1/embeddings"


def _stream(*deltas: dict, finish: str = "stop") -> httpx2.Response:
    chunks = []
    for delta in (*deltas, {}):
        chunk = {
            "id": "chatcmpl-test",
            "object": "chat.completion.chunk",
            "created": 1,
            "model": _MODEL,
            "choices": [{"index": 0, "delta": delta, "finish_reason": None if delta else finish}],
        }
        chunks.append(f"data: {json.dumps(chunk)}\n\n")
    return httpx2.Response(
        200,
        text="".join(chunks) + "data: [DONE]\n\n",
        headers={"content-type": "text/event-stream"},
    )


def _tool(name: str, **args: object) -> httpx2.Response:
    call = {
        "index": 0,
        "id": f"call_{name}",
        "type": "function",
        "function": {"name": name, "arguments": json.dumps(args)},
    }
    return _stream({"role": "assistant", "tool_calls": [call]}, finish="tool_calls")


async def _chat(tmp_path: Path, materials_dir: Path, *, external_keys: bool = False) -> list[dict]:
    path = tmp_path / "index.omlx.sqlite"
    await build_index(materials_dir, path, FakeEmbedder(OMLX_EMBEDDING_MODEL))
    settings = AgentSettings(
        _env_file=None,
        llm_provider="omlx",
        omlx_api_key="fake-local",
        omlx_base_url="http://omlx.test:18080/v1",
        answer_agent_model_name=_MODEL,
        openai_api_key="unused" if external_keys else "",
        gemini_api_key="unused" if external_keys else "",
        index_db_path=str(path),
        chat_db_path=str(tmp_path / "chat.sqlite"),
        materials_dir=str(materials_dir),
    )
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=create_app(settings)), base_url="http://localhost"
    ) as client:
        response = await client.post(
            "/v1/chat",
            json={
                "message": "パーセプトロンとは？",
                "request_token": "550e8400-e29b-41d4-a716-446655440000",
            },
        )
    assert response.status_code == 200
    return parse_sse_events(response.text)


async def test_oMLXで教材を検索して引用と回答を逐次配信する(
    tmp_path: Path, materials_dir: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    requests: list[httpx2.Request] = []
    parts = ["パーセプトロンは", "最も単純な", "ニューラルネットワークです。"]

    async def respond(_self, request: httpx2.Request) -> httpx2.Response:
        requests.append(request)
        if request.url.path == _EMBED:
            vector = await FakeEmbedder(OMLX_EMBEDDING_MODEL).embed(_QUESTION)
            return httpx2.Response(200, json={"data": [{"index": 0, "embedding": vector}]})
        last = json.loads(request.content)["messages"][-1]
        if last["role"] == "user":
            return _tool("vector_search", query=_QUESTION)
        if last["tool_call_id"] == "call_vector_search":
            source_ref = re.search(r"\[quri:source:(S[1-9][0-9]*)\]", last["content"])
            assert source_ref
            return _tool(
                "record_answer_basis", answer_type="grounded", used_source_refs=[source_ref[1]]
            )
        assert last["tool_call_id"] == "call_record_answer_basis"
        return _stream(*({"content": part} for part in parts))

    monkeypatch.setattr(httpx2.AsyncHTTPTransport, "handle_async_request", respond)
    events = await _chat(tmp_path, materials_dir)
    assert [r.url.path for r in requests] == [_CHAT, _EMBED, _CHAT, _CHAT]
    for request in requests:
        assert request.url.netloc == b"omlx.test:18080"
        assert request.headers["authorization"] == "Bearer fake-local"
        body = json.loads(request.content)
        if request.url.path == _EMBED:
            assert body["input"] == ["task: search result | query: パーセプトロン"]
            assert body["model"] == "embeddinggemma-2-bf16"
        else:
            assert body["model"] == _MODEL
            assert body["stream"] is True
    deltas = [e["delta"] for e in events if e["type"] == "text-delta"]
    assert len(deltas) > 1
    assert "".join(deltas) == "".join(parts)
    (source,) = [e for e in events if e["type"] == "source-document"]
    assert source["title"] == "NN 講義ノート"
    assert _QUESTION in source["excerpt"]
    assert events[-1] == {"type": "finish", "reason": "stop"}


async def test_oMLXに接続できなくても外部APIには切り替えずエラーで終わる(
    tmp_path: Path, materials_dir: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    urls = []

    async def disconnect(_self, request: httpx.Request | httpx2.Request) -> Never:
        urls.append(str(request.url))
        raise httpx2.ConnectError("接続できません", request=request)

    # Gemini SDK が使う httpx も捕捉し、外部への切り替えを検出する。
    monkeypatch.setattr(httpx.AsyncHTTPTransport, "handle_async_request", disconnect)
    monkeypatch.setattr(httpx2.AsyncHTTPTransport, "handle_async_request", disconnect)
    events = await _chat(tmp_path, materials_dir, external_keys=True)
    assert set(urls) == {"http://omlx.test:18080/v1/chat/completions"}
    assert [e["type"] for e in events[-2:]] == ["error", "finish"]
    assert events[-1] == {"type": "finish", "reason": "error"}
