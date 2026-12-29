"""LLM_PROVIDER ごとのチャットモデルと埋め込みの組み立てのテスト"""

from pydantic_ai.models.google import GoogleModel
from pydantic_ai.models.openai import OpenAIChatModel, OpenAIResponsesModel

from src.config import AgentSettings
from src.infrastructure.embeddings import GeminiEmbedder, OmlxEmbedder, OpenAIEmbedder
from src.infrastructure.llm_provider import create_llm_provider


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
