"""AgentSettings - アプリケーション設定"""

from typing import Literal

from pydantic import field_validator
from pydantic_settings import BaseSettings

# チャット応答と質問の埋め込みに使う API の提供元。索引を作るときにも同じ値を使う
LlmProviderName = Literal["openai", "gemini", "omlx"]

_DEFAULT_INDEX_DB_PATH = "data/index.sqlite"


class AgentSettings(BaseSettings):
    """アプリケーション設定"""

    llm_provider: LlmProviderName = "openai"
    openai_api_key: str = ""
    gemini_api_key: str = ""
    omlx_base_url: str = ""
    omlx_api_key: str = ""
    answer_agent_model_name: str = ""
    index_db_path: str = _DEFAULT_INDEX_DB_PATH
    chat_db_path: str = "data/chat.sqlite"
    materials_dir: str = "data/materials"
    passage_help_enabled: bool = True
    recall_enabled: bool = False
    public_base_url: str = "http://localhost:8001"
    cors_origins: str = "http://localhost:5173"
    # 1 にすると、質問ごとに回答までの流れをターミナルと quri_trace_file（JSONL）に書き出す
    quri_trace: bool = False
    quri_trace_file: str = "data/traces.jsonl"

    model_config = {"env_file": ".env", "env_file_encoding": "utf-8"}

    @field_validator("index_db_path")
    @classmethod
    def _use_default_index_when_empty(cls, value: str) -> str:
        """.env に空の行が残っていても、未設定と同じく既定の索引を使う"""
        return value or _DEFAULT_INDEX_DB_PATH

    def require_api_key(self) -> str:
        """LLM_PROVIDER に対応する API キーを返す。

        Raises:
            RuntimeError: そのキーが未設定の場合（設定方法を案内する）
        """
        match self.llm_provider:
            case "openai":
                api_key, env_name, placeholder = self.openai_api_key, "OPENAI_API_KEY", "openai"
            case "gemini":
                api_key, env_name, placeholder = self.gemini_api_key, "GEMINI_API_KEY", "gemini"
            case "omlx":
                api_key, env_name, placeholder = self.omlx_api_key, "OMLX_API_KEY", "omlx"
        if not api_key:
            raise RuntimeError(
                f"{env_name} が設定されていません（LLM_PROVIDER={self.llm_provider}）。\n"
                ".env ファイルに以下を設定してください:\n"
                f"  {env_name}=<your-{placeholder}-api-key>"
            )
        return api_key

    def require_omlx_base_url(self) -> str:
        """oMLX の接続先が未設定なら、SDK の既定の接続先を使わずに止める。"""
        if not self.omlx_base_url:
            raise RuntimeError(
                "OMLX_BASE_URL が設定されていません（LLM_PROVIDER=omlx）。\n"
                ".env ファイルに接続先を設定してください。例:\n"
                "  OMLX_BASE_URL=http://host.docker.internal:18080/v1"
            )
        return self.omlx_base_url
