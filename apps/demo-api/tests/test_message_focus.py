"""質問で選んだ文の保存と復元。"""

from uuid import uuid4

import pytest
from httpx import AsyncClient

from tests.conftest import parse_sse_events

_PASSAGE = {
    "type": "material_passage",
    "material_id": str(uuid4()),
    "page_number": 3,
    "text": "選んだ文です。",
}


@pytest.mark.parametrize(
    "invalid",
    [{"page_number": 0}, {"text": ""}, {"text": "文" * 2001}, {"extra": 1}, {"type": "other"}],
)
async def test_不正な選択は受け付けない(client: AsyncClient, invalid: dict) -> None:
    response = await client.post(
        "/v1/chat",
        json={"message": "質問", "request_token": str(uuid4()), "focus": _PASSAGE | invalid},
    )
    assert response.status_code == 422


async def test_選んだ文とページは質問だけに残る(client: AsyncClient) -> None:
    response = await client.post(
        "/v1/chat", json={"message": "質問", "request_token": str(uuid4()), "focus": _PASSAGE}
    )
    events = parse_sse_events(response.text)
    thread_id = next(e["data"]["threadId"] for e in events if e["type"] == "data-thread")
    detail = await client.get(f"/v1/threads/{thread_id}")
    question, answer = detail.json()["messages"]
    assert question["focus"] == _PASSAGE
    assert "focus" not in answer
