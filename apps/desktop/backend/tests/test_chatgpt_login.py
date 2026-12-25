"""ChatGPT へのサインイン（login）を、押し直したときにやり直せることのテスト

本物の OpenAIChatGPTOAuthFlow を、空いているポートで待たせる（OpenAI には接続しない）。
"""

import asyncio
import socket
import urllib.request
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, urlparse

import pytest
from pydantic_ai.exceptions import UserError
from pydantic_ai.providers.openai_chatgpt import OpenAIChatGPTOAuthFlow

from quri_desktop_backend import server


def _free_port() -> int:
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


@pytest.fixture
def redirect_uri(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> str:
    monkeypatch.setenv("QURI_DESKTOP_DATA_DIR", str(tmp_path))
    uri = f"http://127.0.0.1:{_free_port()}/auth/callback"
    monkeypatch.setattr(
        server,
        "create_login_flow",
        lambda _store: OpenAIChatGPTOAuthFlow(app_name="test", redirect_uri=uri),
    )
    return uri


def _callback_url(authorization_url: str, redirect_uri: str, **params: str) -> str:
    state = parse_qs(urlparse(authorization_url).query)["state"][0]
    query = "&".join(f"{name}={value}" for name, value in {"state": state, **params}.items())
    return f"{redirect_uri}?{query}"


async def _deny(authorization_url: str, redirect_uri: str) -> None:
    """利用者が断ったときと同じ戻り先を呼ぶ"""
    await asyncio.to_thread(
        urllib.request.urlopen,
        _callback_url(authorization_url, redirect_uri, error="access_denied"),
    )


async def _next_open_url(events: list[dict[str, Any]], count: int) -> str:
    while sum(e["event"] == "open_url" for e in events) < count:
        await asyncio.sleep(0.01)
    return [e["url"] for e in events if e["event"] == "open_url"][-1]


def test_retry_cancels_waiting_login_and_listens_on_same_port(
    redirect_uri: str,
) -> None:
    """サインインを押し直すと、待っていたサインインを止めて、同じポートで新しく待つ"""

    async def scenario() -> tuple[list[BaseException | None], str, str]:
        backend = server.Backend()
        events: list[dict[str, Any]] = []
        first = asyncio.create_task(backend.login(events.append, {}))
        first_url = await _next_open_url(events, 1)
        second = asyncio.create_task(backend.login(events.append, {}))
        second_url = await _next_open_url(events, 2)
        # 新しいサインインがポートで待っていれば、断った結果がその要求に届く
        await _deny(second_url, redirect_uri)
        results = await asyncio.gather(first, second, return_exceptions=True)
        return results, first_url, second_url

    (first, second), first_url, second_url = asyncio.run(asyncio.wait_for(scenario(), 10))

    assert isinstance(first, asyncio.CancelledError)
    assert isinstance(second, UserError)
    assert "access_denied" in str(second)
    assert first_url != second_url


def test_rapid_retries_leave_only_last_login_waiting(redirect_uri: str) -> None:
    """続けて押し直しても、最後のサインインだけが戻り先を待つ"""

    async def scenario() -> tuple[list[BaseException | None], list[str]]:
        backend = server.Backend()
        events: list[dict[str, Any]] = []
        first = asyncio.create_task(backend.login(events.append, {}))
        await _next_open_url(events, 1)
        # 前のサインインが止まるのを待つ間に、もう一度押す
        second = asyncio.create_task(backend.login(events.append, {}))
        third = asyncio.create_task(backend.login(events.append, {}))
        last_url = await _next_open_url(events, 2)
        await _deny(last_url, redirect_uri)
        results = await asyncio.gather(first, second, third, return_exceptions=True)
        return results, [e["url"] for e in events if e["event"] == "open_url"]

    (first, second, third), opened = asyncio.run(asyncio.wait_for(scenario(), 10))

    assert isinstance(first, asyncio.CancelledError)
    assert isinstance(second, asyncio.CancelledError)
    assert isinstance(third, UserError)
    assert "access_denied" in str(third)
    # 止めたサインインの URL は開かせない
    assert len(opened) == 2


def test_reports_callback_port_held_by_another_app(
    redirect_uri: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    """戻り先のポートをほかのアプリが使い続けていれば、そう伝え、URL を開かせない"""
    monkeypatch.setattr(server, "_CALLBACK_PORT_WAIT", 0.2)
    port = urlparse(redirect_uri).port
    assert port is not None

    async def scenario() -> list[dict[str, Any]]:
        backend = server.Backend()
        events: list[dict[str, Any]] = []
        with socket.socket() as other_app:
            other_app.bind(("127.0.0.1", port))
            other_app.listen()
            with pytest.raises(UserError, match=str(port)):
                await backend.login(events.append, {})
        return events

    # 開けない URL は開かせない
    assert asyncio.run(scenario()) == []
