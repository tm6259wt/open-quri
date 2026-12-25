"""質問だけの Sequence に、ツールの記録と回答が付いていくことのテスト"""

import dataclasses
from datetime import UTC, datetime
from uuid import uuid4

import pytest

from quri_chat_core.domain.entities.message import Message
from quri_chat_core.domain.entities.sequence import Sequence
from quri_chat_core.domain.errors import InvalidAnswerError
from quri_chat_core.domain.trace.trace import Trace
from quri_chat_core.domain.trace.trace_id import TraceId
from quri_chat_core.domain.value_objects.message_id import MessageId
from quri_chat_core.domain.value_objects.message_role import MessageRole
from quri_chat_core.domain.value_objects.sequence_id import SequenceId
from quri_chat_core.domain.value_objects.sequence_type import SequenceType


def _message(role: MessageRole) -> Message:
    return Message(
        id=MessageId(value=uuid4()), role=role, content=role.value, sent_at=datetime.now(UTC)
    )


@pytest.fixture
def asked() -> Sequence:
    """質問だけの Sequence。元の値が残ることも見えるよう、版の分岐の情報も持たせる"""
    sequence_id = SequenceId(value=uuid4())
    return Sequence(
        id=sequence_id,
        type=SequenceType.LEARNER_QUESTION,
        messages=(_message(MessageRole.USER),),
        sibling_index=0,
        sibling_count=1,
        sibling_ids=(sequence_id,),
    )


def test_質問だけのうちは回答がない(asked: Sequence) -> None:
    assert asked.answer is None


def test_記録を更新すると新しい記録に置き換わり回答はないまま(asked: Sequence) -> None:
    first, latest = Trace(id=TraceId(value=uuid4())), Trace(id=TraceId(value=uuid4()))

    updated = asked.with_trace(first).with_trace(latest)

    assert updated == dataclasses.replace(asked, trace=latest)
    assert updated.answer is None


def test_完了すると質問のあとに回答が付き記録は残る(asked: Sequence) -> None:
    trace = Trace(id=TraceId(value=uuid4()))
    answer = _message(MessageRole.ASSISTANT)

    completed = asked.with_trace(trace).complete(answer)

    assert completed.answer == answer
    assert completed == dataclasses.replace(asked, messages=(*asked.messages, answer), trace=trace)


def test_回答は1つしか付けられない(asked: Sequence) -> None:
    completed = asked.complete(_message(MessageRole.ASSISTANT))
    another = _message(MessageRole.ASSISTANT)

    with pytest.raises(InvalidAnswerError):
        completed.complete(another)


def test_アシスタントの発言でなければ回答にできない(asked: Sequence) -> None:
    question = _message(MessageRole.USER)

    with pytest.raises(InvalidAnswerError):
        asked.complete(question)
