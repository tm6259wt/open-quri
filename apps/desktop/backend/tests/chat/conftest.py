"""チャットの API を、決まった文を返すエンジンと移行で作った DB で動かす"""

import json
from collections.abc import AsyncIterator
from pathlib import Path
from typing import Any

import pytest
from httpx import ASGITransport, AsyncClient
from quri_chat_core.application.chat_engine import ChatEngine
from quri_chat_core.application.chat_engine_event import TextDelta
from quri_chat_core.domain.entities.message import Message
from quri_chat_core.domain.value_objects.resolved_scope import ResolvedScope

from quri_desktop_backend import local_api
from quri_desktop_backend.local_files.folders import LocalFolders


class FakeChatEngine:
    async def stream_response(
        self,
        message: str,
        history: tuple[Message, ...],
        resolved_scope: ResolvedScope | None = None,
    ) -> AsyncIterator[TextDelta]:
        yield TextDelta(content="テスト応答です。")


async def _cloud_get(path: str) -> dict[str, Any] | None:
    """クラウドには ml-basics の講座だけがある"""
    return {"title": "機械学習入門"} if path == "/v1/courses/ml-basics" else None


async def _no_check(_source: str) -> dict[str, Any]:
    return {}


@pytest.fixture
def fake_engine() -> ChatEngine:
    return FakeChatEngine()


@pytest.fixture
async def client(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, fake_engine: ChatEngine
) -> AsyncIterator[AsyncClient]:
    monkeypatch.setenv("QURI_DESKTOP_DATA_DIR", str(tmp_path / "app-data"))
    monkeypatch.setattr(local_api, "create_chat_engine", lambda *_args, **_kwargs: fake_engine)
    app = local_api.create_local_api(
        data_dir=tmp_path / "local-api",
        cloud_get=_cloud_get,
        slide_check=_no_check,
        html_check=_no_check,
        local_folders=LocalFolders(tmp_path / "local-folders.json"),
    )
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://quri") as client:
        yield client


def parse_sse_events(body: str) -> list[dict]:
    """SSE の本文を、終わりの [DONE] を除いたイベントの一覧にする"""
    payloads = [
        chunk.strip().removeprefix("data: ") for chunk in body.split("\n\n") if chunk.strip()
    ]
    return [json.loads(payload) for payload in payloads if payload != "[DONE]"]
