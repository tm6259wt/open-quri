"""教材の例で考える問いを出す前の確認。"""

from itertools import pairwise
from uuid import uuid4

import pytest
from pydantic_ai.exceptions import UnexpectedModelBehavior
from pydantic_ai.messages import ModelResponse, ToolCallPart
from pydantic_ai.models.function import FunctionModel

from quri_chat_core.domain.value_objects.focus_view import PageText, PassageView
from quri_chat_core.domain.value_objects.message_focus import MaterialPassage
from quri_chat_core.infrastructure.focus_question_writer import (
    PydanticAIFocusQuestionWriter,
    question_problems,
)

_VIEW = PassageView(
    MaterialPassage(uuid4(), 1, "選んだ文"), "教材", (PageText(1, "値は12と0.5\n今日 は 晴れ"),)
)


@pytest.mark.parametrize(
    "text",
    [
        "何が変わるか考えます。結果は同じですか？",
        "図の右側で何が変わりますか？",
        "左の図で何が変わりますか？",
        "ページの上部で何が変わりますか？",
        "下の表で何が変わりますか？",
        "上の例では何が変わりますか？",
        "What changes on the left?",
        "How does the top chart change?",
        "What changes on the bottom right?",
        "Does this change anything?",
        "Does knowing what was cached change the answer?",
        "left sideで何が変わりますか？",
        "何が変わりますか？どちらが大きいですか？",
        "なぜ増えますか？ なぜ減りますか？",
        "理由は明白です。",
        "図にある『春は曙』は何を表しますか？ 理由も書いてください。",
        "図の『春は曙。夏は夜』は何を表しますか？",
        "What happens in the figure above?",
        "What changes in the diagram on the far right?",
        "What does the chart to the right show?",
        "長くすると、同じになるでしょうか。",
        "長くしたら、同じだと思う？",
        "Que se passe-t-il ? Lequel est le plus grand ?",
        "このページの図では「春は曙。夏は夜」のあとを予測します。何が変わりますか？",
    ],
)
def test_閉じた問いや位置や文字にない引用を戻す(text):
    assert question_problems(text, _VIEW, "説明")


@pytest.mark.parametrize(
    "text",
    [
        "12を0.55にすると、どうなりますか？",
        "1つ目の例を外すと、何が変わりますか？",
        "外れた値を足すと、中央値はどう変わりますか？",
        "上昇すると何が変わりますか？",
        "What would happen?",
        "What changes at 0.5?",
        "What is the right answer?",
        "図には「今日は、晴れ」とあります。長くすると、何が変わりますか？",
        "図の「Sum」を除くと、何が変わりますか？",
        "この2つを「失敗」とまとめたら、何を見逃しますか？",
        "長くすると、何が変わるでしょうか。",
        "長くすると、何が変わりますか",
        "何が変わりますか？なぜですか？",
        "長くしたら、同じと言えますか。理由も説明してください。",
        "Is it still the same? Explain why.",
        "長くすると何倍になるか、理由も含めて説明してください。",
        "長くしたら、同じになりますか？その根拠も書いてください。",
        "何が変わるかを考えてください。",
        "どちらも長い場合を考えてください。何が変わりますか。理由も書いてください。",
        "なぜ短くなるのですか。理由も書いてください。",
        "Why does the distribution skew to the right?",
        "¿Qué pasa si se duplica? Explica por qué.",
        "Que se passe-t-il si on double la longueur ?",
        "ماذا يحدث إذا تضاعف الطول؟ اشرح السبب.",
        "लंबाई दोगुनी करने पर क्या होगा? कारण भी लिखिए।",
    ],
)
def test_作った数や本文にある引用を使う開いた問いは通す(text):
    assert not question_problems(text, _VIEW, "説明")


def test_説明が図から読んだ引用もページの文字にない間は当てにしない():
    text = "「春は晴。夏は夜」の間を空けると、何が変わりますか？"
    assert question_problems(text, _VIEW, "図には「春 は 晴 。 夏 は 夜」とあります。")
    assert not question_problems(text, _VIEW, "説明")


@pytest.mark.parametrize("first", ["同じですか？", "どう変わりますか？"])
async def test_指摘と前の案を渡して作り直す(first):
    calls = []
    replies = [("Question", {"question": first, "main_point": "要点", "answer": "下書き"})]
    if first.startswith("どう"):
        replies.append(("Problems", {"problems": ["wrong premise"]}))
    replies.extend(
        [
            (
                "Question",
                {"question": "何が起きますか？", "main_point": "要点", "answer": "下書き"},
            ),
            ("Fine", {}),
        ]
    )
    records = []
    writer = PydanticAIFocusQuestionWriter(_model(replies, calls), trace_sink=records.append)
    assert await writer.write(view=_VIEW, question="質問", explanation="説明") == "何が起きますか？"
    assert not replies
    assert first in calls[-2]
    assert ("wrong premise" if first.startswith("どう") else "yes/no") in calls[-2]
    assert all("下書き" not in call for call in calls)
    assert "下書き" not in str(records)
    assert [item.text for item in records[0].tries] == [first, "何が起きますか？"]


def _model(replies, calls, requests=None):
    def respond(messages, info):
        assert info.model_settings["max_tokens"] > 0
        assert "質問" in str(messages[0]) and "説明" in str(messages[1])
        assert "circle" not in info.instructions.lower()
        assert "囲ん" not in info.instructions
        assert info.model_request_parameters.thinking == "medium"
        if requests is not None:
            requests.append((messages.copy(), info))
        calls.append(messages[-1].parts[-1].content)
        reply = replies.pop(0)
        if isinstance(reply, Exception):
            raise reply
        kind, args = reply
        tool = next(tool for tool in info.output_tools if tool.name.endswith(kind))
        return ModelResponse(parts=[ToolCallPart(tool.name, args)])

    return FunctionModel(respond, profile={"supports_thinking": True})


async def test_作成と確認と作り直しと再確認を同じ会話で続ける():
    requests = []
    replies = [
        ("Question", {"question": "何が違いますか？", "main_point": "要点", "answer": "下書き"}),
        ("Problems", {"problems": ["not answerable"]}),
        ("Question", {"question": "何が起きますか？", "main_point": "要点", "answer": "下書き"}),
        ("Fine", {}),
    ]
    writer = PydanticAIFocusQuestionWriter(_model(replies, [], requests))
    assert await writer.write(view=_VIEW, question="質問", explanation="説明") == "何が起きますか？"
    assert len(requests) == 4
    for (previous, before), (current, after) in pairwise(requests):
        assert current[:-2] == previous
        assert isinstance(current[-2], ModelResponse)
        assert after.instructions == before.instructions
        assert after.output_tools == before.output_tools


async def test_アプリが指摘したら案の直後に作り直す():
    requests = []
    replies = [
        ("Question", {"question": "同じですか？", "main_point": "要点", "answer": "下書き"}),
        ("NoQuestion", {"reason": "例がない"}),
    ]
    writer = PydanticAIFocusQuestionWriter(_model(replies, [], requests))
    assert await writer.write(view=_VIEW, question="質問", explanation="説明") is None
    draft, rewrite = [messages for messages, _ in requests]
    assert rewrite[:-2] == draft
    assert rewrite[-2].parts[0].args["question"] == "同じですか？"


async def test_確認に失敗したら同じ確認を送り直して成功した分だけ引き継ぐ():
    requests = []
    replies = [
        ("Question", {"question": "何が違いますか？", "main_point": "要点", "answer": "下書き"}),
        UnexpectedModelBehavior("token limit"),
        ("Problems", {"problems": ["not answerable"]}),
        ("NoQuestion", {"reason": "例がない"}),
    ]
    writer = PydanticAIFocusQuestionWriter(_model(replies, [], requests))
    assert await writer.write(view=_VIEW, question="質問", explanation="説明") is None
    _, failed, retry, rewrite = [messages for messages, _ in requests]
    assert failed[:-1] == retry[:-1]
    assert failed[-1].parts[-1].content == retry[-1].parts[-1].content
    assert rewrite[:-2] == retry
    assert rewrite[-2].parts[0].args == {"problems": ["not answerable"]}


async def test_二回作り直しても指摘が残れば出さない():
    calls = []
    replies = [
        ("Question", {"question": "何が違いますか？", "main_point": "要点", "answer": "下書き"}),
        ("Problems", {"problems": ["not answerable"]}),
    ] * 3
    writer = PydanticAIFocusQuestionWriter(_model(replies, calls))
    assert await writer.write(view=_VIEW, question="質問", explanation="説明") is None
    assert not replies


async def test_モデルが返せない回があれば作り直す():
    failure = UnexpectedModelBehavior("token limit")
    question = {"question": "何が起きますか？", "main_point": "要点", "answer": "下書き"}
    replies, records = [failure, ("Question", question), ("Fine", {})], []
    writer = PydanticAIFocusQuestionWriter(_model(replies, []), trace_sink=records.append)
    assert await writer.write(view=_VIEW, question="質問", explanation="説明") == "何が起きますか？"
    assert [(item.text, item.problems) for item in records[0].tries] == [
        (None, ("token limit",)),
        ("何が起きますか？", ()),
    ]
    writer = PydanticAIFocusQuestionWriter(_model([failure] * 3, []))
    with pytest.raises(UnexpectedModelBehavior):
        await writer.write(view=_VIEW, question="質問", explanation="説明")


async def test_空白だけの出力を問いなしの判断にしない():
    replies = [("Question", {"question": "   ", "main_point": "要点", "answer": "下書き"})] * 6
    writer = PydanticAIFocusQuestionWriter(_model(replies, []))
    with pytest.raises(UnexpectedModelBehavior):
        await writer.write(view=_VIEW, question="質問", explanation="説明")


async def test_選んだ所について問いを作り照らす():
    from quri_chat_core.domain.value_objects.focus_view import PagePicture, RegionView
    from quri_chat_core.domain.value_objects.message_focus import MaterialRegion, PageBox

    calls = []
    replies = [
        ("Question", {"question": "何が変わりますか？", "main_point": "要点", "answer": "答え"}),
        ("Fine", {}),
    ]
    writer = PydanticAIFocusQuestionWriter(_model(replies, calls))
    picture = PagePicture(b"png", "image/png", 400, 300)
    view = RegionView(MaterialRegion(uuid4(), 1, PageBox(0, 0, 1, 1)), "教材", (), picture, picture)
    assert (
        await writer.write(view=view, question="質問", explanation="説明") == "何が変わりますか？"
    )
    assert len(calls) == 2
    for task in calls:
        assert "chosen part" in task and "passage" not in task
        assert "circle" not in task.lower()
        assert "囲ん" not in task


async def test_ページ全体の要点について問いを作り照らす():
    from quri_chat_core.domain.value_objects.focus_view import PageView
    from quri_chat_core.domain.value_objects.message_focus import MaterialPage

    calls = []
    replies = [
        ("Question", {"question": "何が変わりますか？", "main_point": "要点", "answer": "答え"}),
        ("Fine", {}),
    ]
    writer = PydanticAIFocusQuestionWriter(_model(replies, calls))
    view = PageView(MaterialPage(uuid4(), 1), "教材", (PageText(1, "本文"),))
    assert (
        await writer.write(view=view, question="質問", explanation="説明") == "何が変わりますか？"
    )
    assert len(calls) == 2
    assert all("main point of the page" in task and "passage" not in task for task in calls)
