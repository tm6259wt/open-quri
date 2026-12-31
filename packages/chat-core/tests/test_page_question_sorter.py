"""表示中のページを質問に付けるかどうかの判定。"""

from uuid import uuid4

import pytest
from pydantic_ai.messages import ModelMessage, ModelResponse, TextPart
from pydantic_ai.models.function import AgentInfo, FunctionModel
from pydantic_ai.usage import RequestUsage

from quri_chat_core.domain.value_objects.focus_view import PageText, PageView
from quri_chat_core.domain.value_objects.message_focus import MaterialPage
from quri_chat_core.infrastructure.page_question_sorter import PydanticAIPageQuestionSorter

_VIEW = PageView(MaterialPage(uuid4(), 42), "教材", (PageText(42, "見出し"),))


@pytest.mark.parametrize(
    ("reply", "outcome"),
    [
        (" PAGE\n", "page"),
        ("pAgE.", "page"),
        ("OTHER", "other"),
        ("NOT PAGE", "other"),
        ("PAGE..", "other"),
        ("PAGE is open.", "other"),
    ],
)
async def test_PAGEの一語だけをページの話とする(reply: str, outcome: str) -> None:
    async def answer(_messages: list[ModelMessage], _info: AgentInfo) -> ModelResponse:
        return ModelResponse(
            parts=[TextPart(reply)], usage=RequestUsage(input_tokens=70, output_tokens=2)
        )

    result = await PydanticAIPageQuestionSorter(FunctionModel(answer)).sort(_VIEW, "これ", ())
    assert result.outcome == outcome
    assert (result.input_tokens, result.output_tokens) == (70, 2)


async def test_ページの冒頭と直近二件に絞り前の質問のページを添える() -> None:
    from datetime import UTC, datetime

    from pydantic_ai.messages import ModelRequest, UserPromptPart

    from quri_chat_core.domain.entities.message import Message
    from quri_chat_core.domain.value_objects.message_id import MessageId
    from quri_chat_core.domain.value_objects.message_role import MessageRole

    def message(role, text, focus=None):
        return Message(MessageId(uuid4()), role, text, datetime.now(UTC), focus=focus)

    history = (
        message(MessageRole.USER, "古い発言"),
        message(MessageRole.USER, "あ" * 201, MaterialPage(uuid4(), 41)),
        message(MessageRole.ASSISTANT, "い" * 201),
    )
    view = PageView(_VIEW.page, "教材", (PageText(42, " \n先頭\n  " + "文" * 500),))

    async def answer(messages: list[ModelMessage], info: AgentInfo) -> ModelResponse:
        assert info.model_settings is not None
        assert info.model_settings["max_tokens"] == 400
        assert info.model_settings["max_retries"] == 0
        request = messages[-1]
        assert isinstance(request, ModelRequest)
        prompt = request.parts[-1]
        assert isinstance(prompt, UserPromptPart)
        assert prompt.content == (
            f"[Open slide]\n教材 p.42\n先頭 {'文' * 497}\n\n"
            f"[Earlier talk]\nuser (about p.41): {'あ' * 200}\nassistant: {'い' * 200}\n\n"
            "[Message]\n続き"
        )
        return ModelResponse(parts=[TextPart("OTHER")])

    await PydanticAIPageQuestionSorter(FunctionModel(answer)).sort(view, "続き", history)
