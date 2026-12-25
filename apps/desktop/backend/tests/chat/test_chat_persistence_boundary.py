"""保存後の完了metadata失敗を未保存扱いしないことを検証する。"""

from collections.abc import AsyncIterator
from typing import cast
from uuid import uuid4

import pytest
from quri_chat_core.application.chat_engine import ChatEngine
from quri_chat_core.application.chat_engine_event import TextDelta
from quri_chat_core.application.chat_stream_event import PersistenceResultUnconfirmedError
from quri_chat_core.domain.entities.message import Message
from quri_chat_core.domain.entities.sequence import Sequence
from quri_chat_core.domain.entities.thread import Thread
from quri_chat_core.domain.value_objects.message_id import MessageId
from quri_chat_core.domain.value_objects.sequence_id import SequenceId
from quri_chat_core.domain.value_objects.sequence_type import SequenceType
from quri_chat_core.domain.value_objects.thread_id import ThreadId
from quri_chat_core.domain.value_objects.user_id import UserId

from quri_desktop_backend.chat.use_case import (
    ChatInput,
    ChatRepository,
    ChatUseCase,
    ScopeResolver,
)


class MissingMetadataRepository:
    def __init__(self) -> None:
        self.saved = False

    async def create_thread(self, **_kwargs: object) -> Thread:
        return Thread(id=ThreadId(value=uuid4()))

    async def add_sequence_with_messages(
        self, *, messages: tuple[Message, ...], **_kwargs: object
    ) -> Sequence:
        return Sequence(
            id=SequenceId(value=uuid4()),
            type=SequenceType.LEARNER_QUESTION,
            messages=messages,
            sibling_ids=None,
        )

    async def save_sequence(self, _thread_id: ThreadId, sequence: Sequence) -> None:
        self.saved = sequence.answer is not None


class TextEngine:
    async def stream_response(self, *_args: object, **_kwargs: object) -> AsyncIterator[TextDelta]:
        yield TextDelta(content="保存済み応答")


async def test_保存後のmetadata不備は結果不明エラーに分類する() -> None:
    repository = MissingMetadataRepository()
    use_case = ChatUseCase(
        cast(ChatRepository, repository),
        cast(ChatEngine, TextEngine()),
        scope_resolver=cast(ScopeResolver, object()),
    )

    with pytest.raises(PersistenceResultUnconfirmedError):
        async for _event in use_case.execute(
            ChatInput(
                user_sub=UserId(value="local-user"),
                thread_id=None,
                message="質問",
            ),
            assistant_message_id=MessageId(value=uuid4()),
        ):
            pass

    assert repository.saved is True
