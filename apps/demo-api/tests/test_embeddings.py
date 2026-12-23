"""Gemini と oMLX の HTTP 通信を差し替え、埋め込みの入力と応答の扱いを確かめる。"""

import json

import httpx
import pytest
from google import genai
from google.genai import types
from openai import AsyncOpenAI

from src.infrastructure.embeddings import GEMINI_EMBEDDING_MODEL, GeminiEmbedder, OmlxEmbedder

_BATCH_EMBED_PATH = f"/v1beta/models/{GEMINI_EMBEDDING_MODEL.name}:batchEmbedContents"


class RecordingTransport(httpx.AsyncBaseTransport):
    """batchEmbedContents へのリクエストを記録し、入力と同じ数の埋め込みを返す"""

    def __init__(self) -> None:
        self.requests: list[httpx.Request] = []

    async def handle_async_request(self, request: httpx.Request) -> httpx.Response:
        if request.url.path != _BATCH_EMBED_PATH:
            return httpx.Response(404, json={"error": {"code": 404, "message": "not found"}})
        self.requests.append(request)
        requests = json.loads(request.content)["requests"]
        embeddings = [{"values": [float(i), 0.5]} for i, _ in enumerate(requests)]
        return httpx.Response(200, json={"embeddings": embeddings})


def _client(transport: httpx.AsyncBaseTransport) -> genai.Client:
    return genai.Client(
        api_key="fake-gemini-key",
        http_options=types.HttpOptions(
            httpx_async_client=httpx.AsyncClient(transport=transport),
        ),
    )


def _sent_requests(transport: RecordingTransport) -> list[dict]:
    return [r for request in transport.requests for r in json.loads(request.content)["requests"]]


class TestGeminiEmbedder:
    async def test_質問は検索クエリ用として埋め込みモデルと次元数を指定して埋め込む(self) -> None:
        transport = RecordingTransport()
        embedder = GeminiEmbedder(_client(transport))

        vector = await embedder.embed("パーセプトロンとは")

        assert vector == [0.0, 0.5]
        (sent,) = _sent_requests(transport)
        assert sent["model"] == f"models/{GEMINI_EMBEDDING_MODEL.name}"
        assert sent["taskType"] == "RETRIEVAL_QUERY"
        assert sent["outputDimensionality"] == GEMINI_EMBEDDING_MODEL.dimensions

    async def test_教材のチャンクは検索対象の文書として入力順に埋め込む(self) -> None:
        transport = RecordingTransport()
        embedder = GeminiEmbedder(_client(transport))

        vectors = await embedder.embed_batch(["一つ目", "二つ目", "三つ目"])

        assert vectors == [[0.0, 0.5], [1.0, 0.5], [2.0, 0.5]]
        sent = _sent_requests(transport)
        assert [r["content"]["parts"][0]["text"] for r in sent] == ["一つ目", "二つ目", "三つ目"]
        assert {r["taskType"] for r in sent} == {"RETRIEVAL_DOCUMENT"}
        assert {r["outputDimensionality"] for r in sent} == {GEMINI_EMBEDDING_MODEL.dimensions}

    def test_埋め込みの種類はGeminiの埋め込みモデルである(self) -> None:
        embedder = GeminiEmbedder(_client(RecordingTransport()))

        assert embedder.model == GEMINI_EMBEDDING_MODEL
        assert GEMINI_EMBEDDING_MODEL.name == "gemini-embedding-001"


def _omlx_client(handler) -> AsyncOpenAI:
    return AsyncOpenAI(
        api_key="fake",
        base_url="http://omlx.test/v1",
        http_client=httpx.AsyncClient(transport=httpx.MockTransport(handler)),
    )


async def test_oMLXで教材に文書用の接頭辞を付けて入力順に戻す() -> None:
    def respond(request: httpx.Request) -> httpx.Response:
        assert request.url.path == "/v1/embeddings"
        body = json.loads(request.content)
        assert body["model"] == "embeddinggemma-2-bf16"
        assert body["encoding_format"] == "float"
        assert body["input"] == ["title: none | text: 甲", "title: none | text: 乙"]
        return httpx.Response(
            200, json={"data": [{"index": i, "embedding": [float(i)] * 768} for i in (1, 0)]}
        )

    async with _omlx_client(respond) as client:
        assert await OmlxEmbedder(client).embed_batch(["甲", "乙"]) == [[0.0] * 768, [1.0] * 768]


async def test_oMLXで質問には検索用の接頭辞を付ける() -> None:
    def respond(request: httpx.Request) -> httpx.Response:
        assert json.loads(request.content)["input"] == ["task: search result | query: 質問"]
        return httpx.Response(200, json={"data": [{"index": 0, "embedding": [0.5] * 768}]})

    async with _omlx_client(respond) as client:
        assert await OmlxEmbedder(client).embed("質問") == [0.5] * 768


async def test_oMLXの応答に索引と次元数が異なるベクトルがあれば拒否する() -> None:
    def respond(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            json={
                "data": [{"index": 0, "embedding": [0.5] * 768}, {"index": 1, "embedding": [0.5]}]
            },
        )

    async with _omlx_client(respond) as client:
        with pytest.raises(ValueError, match="768"):
            await OmlxEmbedder(client).embed_batch(["甲", "乙"])
