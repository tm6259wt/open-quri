"""demo-api と同じ設定で、埋め込みと回答のモデルが答えるかを確かめる

apps/demo-api で実行する。答えれば 0 を返し、答えなければ理由を出して 1 を返す。
"""

import asyncio
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path.cwd()))

from pydantic_ai.direct import model_request  # noqa: E402
from pydantic_ai.messages import ModelRequest  # noqa: E402

from src.config import AgentSettings  # noqa: E402
from src.infrastructure.llm_provider import create_llm_provider  # noqa: E402

_TIMEOUT_S = 60


def _redact(text: str, secret: str) -> str:
    return text.replace(secret, "***")


async def main() -> int:
    settings = AgentSettings()
    api_key = settings.require_api_key()
    provider = create_llm_provider(settings)
    started = time.monotonic()
    try:
        async with asyncio.timeout(_TIMEOUT_S):
            await provider.create_embedder().embed("確認")
            await model_request(
                provider.create_chat_model(settings.answer_agent_model_name),
                [ModelRequest.user_text_prompt("OK とだけ答えて")],
            )
    except Exception as error:
        print(_redact(f"{settings.llm_provider}: {type(error).__name__}: {error}", api_key))
        return 1
    print(f"{settings.llm_provider}（{time.monotonic() - started:.1f} 秒で答えました）")
    return 0


if __name__ == "__main__":
    raise SystemExit(asyncio.run(main()))
