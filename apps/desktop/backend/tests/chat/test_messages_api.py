"""メッセージフィードバック API のテスト"""

from httpx import AsyncClient

from tests.chat.conftest import parse_sse_events


async def _create_chat_and_get_message_id(client: AsyncClient) -> tuple[str, str]:
    """チャットを実行し (thread_id, assistant_message_id) を返す。"""
    sse_response = await client.post(
        "/v1/chat",
        json={
            "message": "フィードバックテスト",
            "request_token": "550e8400-e29b-41d4-a716-446655440099",
        },
    )
    assert sse_response.status_code == 200
    events = parse_sse_events(sse_response.text)
    start_event = next(e for e in events if e.get("type") == "start")
    data_thread_event = next(e for e in events if e.get("type") == "data-thread")
    return data_thread_event["data"]["threadId"], start_event["messageId"]


class TestSetMessageFeedback:
    """PUT /v1/messages/{message_id}/feedback"""

    async def test_SSEのmessageIdに_good_フィードバックを付与できる(
        self, client: AsyncClient
    ) -> None:
        _, message_id = await _create_chat_and_get_message_id(client)
        response = await client.put(
            f"/v1/messages/{message_id}/feedback",
            json={"type": "good"},
        )
        assert response.status_code == 204

    async def test_SSEのmessageIdに_bad_フィードバックを付与できる(
        self, client: AsyncClient
    ) -> None:
        _, message_id = await _create_chat_and_get_message_id(client)
        response = await client.put(
            f"/v1/messages/{message_id}/feedback",
            json={"type": "bad"},
        )
        assert response.status_code == 204

    async def test_フィードバック後にスレッド詳細を取得するとfeedbackが反映される(
        self, client: AsyncClient
    ) -> None:
        thread_id, message_id = await _create_chat_and_get_message_id(client)
        await client.put(
            f"/v1/messages/{message_id}/feedback",
            json={"type": "good"},
        )
        # スレッド詳細でフィードバックを確認
        detail_response = await client.get(f"/v1/threads/{thread_id}")
        messages = detail_response.json()["messages"]
        asst_msgs = [m for m in messages if m["role"] == "assistant"]
        assert len(asst_msgs) == 1
        assert asst_msgs[0]["feedback"] == "good"

    async def test_存在しないメッセージIDは404を返す(self, client: AsyncClient) -> None:
        response = await client.put(
            "/v1/messages/00000000-0000-0000-0000-000000000000/feedback",
            json={"type": "good"},
        )
        assert response.status_code == 404


class TestClearMessageFeedback:
    """DELETE /v1/messages/{message_id}/feedback"""

    async def test_フィードバックを解除できる(self, client: AsyncClient) -> None:
        _, message_id = await _create_chat_and_get_message_id(client)
        # まずフィードバックを付与する
        await client.put(f"/v1/messages/{message_id}/feedback", json={"type": "good"})
        # 解除する
        response = await client.delete(f"/v1/messages/{message_id}/feedback")
        assert response.status_code == 204

    async def test_フィードバック解除後はfeedbackがnullになる(self, client: AsyncClient) -> None:
        thread_id, message_id = await _create_chat_and_get_message_id(client)
        await client.put(f"/v1/messages/{message_id}/feedback", json={"type": "good"})
        await client.delete(f"/v1/messages/{message_id}/feedback")

        detail_response = await client.get(f"/v1/threads/{thread_id}")
        messages = detail_response.json()["messages"]
        asst_msgs = [m for m in messages if m["role"] == "assistant"]
        assert asst_msgs[0]["feedback"] is None

    async def test_存在しないメッセージIDは404を返す(self, client: AsyncClient) -> None:
        response = await client.delete("/v1/messages/00000000-0000-0000-0000-000000000000/feedback")
        assert response.status_code == 404
