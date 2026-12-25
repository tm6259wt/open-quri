"""ローカルの API が、会話をデスクトップ版の DB に保存するテスト"""

from collections.abc import AsyncIterator
from pathlib import Path
from typing import Any

import pytest
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient
from pydantic_ai.messages import ModelMessage
from pydantic_ai.models.function import AgentInfo, FunctionModel

from quri_desktop_backend import local_api
from quri_desktop_backend.local_files.folders import LocalFolders


async def _answer(_messages: list[ModelMessage], _info: AgentInfo) -> AsyncIterator[str]:
    yield "回答です。"


async def _no_cloud(_path: str) -> dict[str, Any] | None:
    return None


async def _no_check(_source: str) -> dict[str, Any]:
    return {}


def _api(data_dir: Path) -> FastAPI:
    return local_api.create_local_api(
        data_dir=data_dir,
        cloud_get=_no_cloud,
        slide_check=_no_check,
        html_check=_no_check,
        local_folders=LocalFolders(data_dir / "local-folders.json"),
    )


def _client(app: FastAPI) -> AsyncClient:
    return AsyncClient(transport=ASGITransport(app=app), base_url="http://quri")


@pytest.fixture(autouse=True)
def _answer_without_chatgpt(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """ChatGPT の代わりに決まった文を返すモデルで答え、資格情報は一時の場所を見る"""
    monkeypatch.setenv("QURI_DESKTOP_DATA_DIR", str(tmp_path / "app-data"))
    monkeypatch.setattr(
        local_api,
        "OpenAIResponsesModel",
        lambda *_args, **_kwargs: FunctionModel(stream_function=_answer),
    )


async def test_conversation_survives_api_recreation(tmp_path: Path) -> None:
    """質問した会話は、API を作り直しても残る"""
    data_dir = tmp_path / "local-api"
    async with _client(_api(data_dir)) as client:
        response = await client.post(
            "/v1/chat",
            json={"message": "質問です", "request_token": "550e8400-e29b-41d4-a716-446655440000"},
        )
        assert response.status_code == 200

    # アプリを起動し直したときと同じく、同じ場所の DB から新しく API を組み立てる
    async with _client(_api(data_dir)) as client:
        threads = (await client.get("/v1/threads")).json()["threads"]
        assert len(threads) == 1
        thread = (await client.get(f"/v1/threads/{threads[0]['id']}")).json()

    assert [(m["role"], m["content"]) for m in thread["messages"]] == [
        ("user", "質問です"),
        ("assistant", "回答です。"),
    ]
    assert (data_dir / "db.sqlite").exists()
