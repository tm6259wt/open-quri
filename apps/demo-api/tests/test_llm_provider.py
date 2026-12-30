"""LLM_PROVIDER ごとのチャットモデルと埋め込みの組み立てのテスト"""

import json
from uuid import uuid4

import httpx
from openai import AsyncOpenAI
from pydantic_ai.models.google import GoogleModel
from pydantic_ai.models.openai import OpenAIChatModel, OpenAIResponsesModel
from quri_chat_core.domain.value_objects.focus_view import PagePicture, PageText, PassageView
from quri_chat_core.domain.value_objects.message_focus import MaterialPassage
from quri_chat_core.infrastructure.pydantic_ai_engine import PydanticAIChatEngine

from src.config import AgentSettings
from src.infrastructure.embeddings import GeminiEmbedder, OmlxEmbedder, OpenAIEmbedder
from src.infrastructure.llm_provider import OmlxLlmProvider, create_llm_provider


class TestCreateLlmProvider:
    def test_OpenAIではOpenAIのチャットモデルと埋め込みを使う(self) -> None:
        provider = create_llm_provider(
            AgentSettings(llm_provider="openai", openai_api_key="sk-fake")
        )

        model = provider.create_chat_model("gpt-5.4")

        assert isinstance(model, OpenAIResponsesModel)
        assert model.model_name == "gpt-5.4"
        assert isinstance(provider.create_embedder(), OpenAIEmbedder)

    def test_GeminiではGeminiのチャットモデルと埋め込みを使う(self) -> None:
        provider = create_llm_provider(
            AgentSettings(llm_provider="gemini", gemini_api_key="gemini-fake")
        )

        model = provider.create_chat_model("gemini-3.5-flash-lite")

        assert isinstance(model, GoogleModel)
        assert model.model_name == "gemini-3.5-flash-lite"
        assert isinstance(provider.create_embedder(), GeminiEmbedder)

    def test_oMLXではChatCompletionsとローカルの埋め込みを使う(self) -> None:
        provider = create_llm_provider(
            AgentSettings(
                _env_file=None,
                llm_provider="omlx",
                omlx_api_key="fake",
                omlx_base_url="http://omlx.test/v1",
            )
        )
        model = provider.create_chat_model("local")
        assert isinstance(model, OpenAIChatModel)
        assert model.model_name == "local"
        assert model.system == "omlx"
        assert isinstance(provider.create_embedder(), OmlxEmbedder)


async def test_oMLXには文を選んだときだけ低い推論レベルとページ画像を送る() -> None:
    bodies = []

    def reply(request: httpx.Request) -> httpx.Response:
        bodies.append(json.loads(request.content))
        chunk = {
            "id": "test",
            "created": 1,
            "model": "local",
            "object": "chat.completion.chunk",
            "choices": [
                {
                    "index": 0,
                    "delta": {"role": "assistant", "content": "説明"},
                    "finish_reason": "stop",
                }
            ],
        }
        return httpx.Response(
            200,
            headers={"content-type": "text/event-stream"},
            text=f"data: {json.dumps(chunk)}\n\ndata: [DONE]\n\n",
        )

    async with httpx.AsyncClient(transport=httpx.MockTransport(reply)) as http:
        provider = OmlxLlmProvider(
            AsyncOpenAI(http_client=http, base_url="http://omlx.test/v1", api_key="fake")
        )
        engine = PydanticAIChatEngine(model=provider.create_chat_model("local"))
        view = PassageView(
            MaterialPassage(uuid4(), 1, "文"),
            "教材",
            (PageText(1, "本文"),),
            PagePicture(b"png", "image/png", 1280, 720),
        )
        for passage in (view, None):
            async for _ in engine.stream_response("質問", (), focus_view=passage):
                pass
    assert bodies[0]["reasoning_effort"] == "low"
    image = bodies[0]["messages"][-1]["content"][1]
    assert image["type"] == "image_url"
    assert image["image_url"]["url"] == "data:image/png;base64,cG5n"
    assert "reasoning_effort" not in bodies[1]
