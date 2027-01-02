"""本を閉じてから思い出す問いを作る。"""

import asyncio
from dataclasses import replace
from uuid import uuid4

import pytest
from pydantic_ai.exceptions import UnexpectedModelBehavior
from pydantic_ai.messages import BinaryContent, ModelResponse, ThinkingPart, ToolCallPart
from pydantic_ai.models.function import FunctionModel

from quri_chat_core.application.recall_question_writer import RecallQuestionWriter
from quri_chat_core.domain.value_objects.focus_view import (
    PagePicture,
    PageText,
    PageView,
    PassageView,
    RegionView,
    focus_of,
)
from quri_chat_core.domain.value_objects.message_focus import (
    MaterialPage,
    MaterialPassage,
    MaterialRegion,
    PageBox,
)
from quri_chat_core.domain.value_objects.recall_question import RecallQuestion, RecallTalk
from quri_chat_core.infrastructure.focus_prompt import focus_prompt, question_prompts
from quri_chat_core.infrastructure.recall_question_writer import PydanticAIRecallQuestionWriter

_ID = uuid4()
_PAGES = (PageText(2, "雨が降る。"),)
_PICTURE = PagePicture(b"page", "image/png", 400, 300)
_PASSAGE = PassageView(MaterialPassage(_ID, 2, "雨"), "本文", _PAGES, _PICTURE)
_PAGE = PageView(MaterialPage(_ID, 2), "本文", _PAGES, _PICTURE)
_REGION = RegionView(
    MaterialRegion(_ID, 2, PageBox(0, 0, 0.5, 0.5)),
    "本文",
    _PAGES,
    _PICTURE,
    replace(_PICTURE, data=b"crop"),
)
_IMAGE = BinaryContent(data=b"page", media_type="image/png")
_CROP = BinaryContent(data=b"crop", media_type="image/png")


@pytest.mark.parametrize(
    ("view", "place", "images"),
    [
        (_PASSAGE, "Passage: 「雨」", [_IMAGE]),
        (replace(_PASSAGE, picture=None), "Passage: 「雨」", []),
        (_PAGE, "The student asks about this page.", [_IMAGE]),
        (replace(_PAGE, picture=None), "The student asks about this page.", []),
        (_REGION, "The student chose a part of this page.", [_IMAGE, _CROP]),
    ],
)
def test_説明とその後の問いで教材と質問の書式を保つ(view, place, images):
    material = (
        "[What the student is looking at]\nMaterial: 本文\nPage: 2\n"
        f"{place}\n\nTexts of the pages:\n--- p.2 ---\n雨が降る。"
    )
    first = (
        [material, *images, "[Student]\nなぜ？"] if images else material + "\n\n[Student]\nなぜ？"
    )
    assert focus_prompt(view, "なぜ？") == first
    focus = focus_of(view)
    assert question_prompts([(focus, "なぜ？"), (focus, "いつ？")], view) == [
        first,
        "[What the student is looking at]\nPage: 2 (its texts and picture are in the earlier message)\n"
        f"{place}\n\n[Student]\nいつ？",
    ]


@pytest.mark.parametrize(("field", "limit"), [("question", 500), ("answer", 2000), ("hint", 500)])
def test_問いと答えとヒントには空白だけの文や上限を超える文を入れられない(field, limit):
    base = RecallQuestion("いつ？", "明日")
    assert getattr(replace(base, **{field: "字" * limit}), field) == "字" * limit
    for bad in ("", "　 \n", "字" * (limit + 1)):
        with pytest.raises(ValueError):
            replace(base, **{field: bad})


_NONE = ("NothingToAsk", {"reason": "題だけ"})
_MADE = {"question": "いつ降りますか？", "answer": "明日", "hint": "曜日"}
_FINE = ("Fine", {})


def _draft(**args):
    return ("Draft", {"to_recall": "雨は明日降る", **_MADE, **args})


_DRAFT = _draft()


def _writer(replies, calls, records=None) -> RecallQuestionWriter:
    def respond(messages, info):
        calls.append((messages, info))
        reply = replies.pop(0)
        if isinstance(reply, ModelResponse):
            return reply
        kind, args = reply
        tool = next(tool for tool in info.output_tools if tool.name.endswith("_" + kind))
        return ModelResponse(parts=[ToolCallPart(tool.name, args)])

    return PydanticAIRecallQuestionWriter(
        FunctionModel(respond, profile={"supports_thinking": True}),
        trace_sink=records.append if records is not None else None,
    )


async def test_問うことがなければ照らさない():
    calls = []
    writer = _writer([_NONE], calls)
    assert await writer.write(view=_PAGE, title="天気", talks=[], language="ja") is None
    assert len(calls) == 1


@pytest.mark.parametrize(
    ("view", "images"), [(_PAGE, [_IMAGE]), (_PASSAGE, [_IMAGE]), (_REGION, [_IMAGE, _CROP])]
)
async def test_別の会話で同じ教材に思い出したいことと問いと答えを添えて照らす(view, images):
    calls = []
    writer = _writer([_DRAFT, _FINE], calls)
    assert await writer.write(view=view, title="天気", talks=[], language="en") == RecallQuestion(
        **_MADE
    )
    (write, author), (check, reader) = calls
    assert len(write) == len(check) == 1
    assert author.instructions != reader.instructions
    assert "LaTeX" in author.instructions
    for messages, info in calls:
        assert info.model_request_parameters.thinking == "medium"
        assert info.model_settings["max_tokens"] == 2200
        material, *pictures, _ = messages[0].parts[0].content
        assert "Material: 天気" in material and "本文" not in material
        assert "雨が降る。" in material
        assert pictures == images
        assert "[Conversation]" not in str(messages[0].parts)
    assert write[0].parts[0].content[-1] == "[Language]\nen"
    assert check[0].parts[0].content == [
        *write[0].parts[0].content[:-1],
        "[Language]\nen\n\n[To recall]\n雨は明日降る"
        "\n\n[Question]\nいつ降りますか？\n\n[Answer]\n明日",
    ]


async def test_選んだ文と直近の四往復と画面の言葉は指示に混ぜない():
    calls = []
    writer = _writer([_DRAFT, _FINE] * 2, calls)
    talks = [RecallTalk(str(i), str(i + 10)) for i in range(4)]
    talks.append(RecallTalk("問" * 1500 + "余り", "答" * 1500 + "余り"))
    await writer.write(
        view=replace(_PASSAGE, picture=None), title="天気", talks=talks, language="ja"
    )
    await writer.write(view=_PAGE, title="気候", talks=[RecallTalk("時刻", "朝")], language="en")
    for (first, a), (second, b) in zip(calls[:2], calls[2:], strict=True):
        assert a.instructions == b.instructions
        assert "雨" not in a.instructions and "時刻" not in a.instructions
        assert "Passage: 「雨」" in str(first)
        task = first[0].parts[0].content[-1]
        assert task.split("\n\n[To recall]")[0] == (
            "[Conversation]\nStudent: 1\nYou: 11\nStudent: 2\nYou: 12\nStudent: 3\nYou: 13\n"
            f"Student: {'問' * 1500}\nYou: {'答' * 1500}\n\n[Language]\nja"
        )
        assert (
            "[Conversation]\nStudent: 時刻\nYou: 朝\n\n[Language]\nen"
            in second[0].parts[0].content[-1]
        )


_PROBLEMS = ("Problems", {"problems": ["pages: wrong day", "alone: missing subject"]})


@pytest.mark.parametrize(
    ("reply", "expected"),
    [(_NONE, None), (_draft(question="図3では？"), RecallQuestion("図3では？", "明日", "曜日"))],
)
async def test_照合の指摘を元の会話に戻し書き直した結果を照合せず返す(reply, expected):
    calls, records = [], []
    writer = _writer([_DRAFT, _PROBLEMS, reply], calls, records)
    result = await writer.write(view=_PAGE, title="天気", talks=[], language="ja")
    assert result == expected
    (first, author), _, (again, rewriter) = calls
    assert author.instructions == rewriter.instructions
    assert again[0].parts == first[0].parts
    assert again[1].parts[0].args == _DRAFT[1]
    assert again[-1].parts[-1].content == (
        "Another reader found this:\n- pages: wrong day\n- alone: missing subject\n"
        "Write it again so that all points hold, or give no question."
    )
    (trace,) = records
    assert [attempt.text for attempt in trace.tries] == [
        "いつ降りますか？",
        expected.question if expected else None,
    ]
    assert trace.tries[0].problems == tuple(_PROBLEMS[1]["problems"])


@pytest.mark.parametrize(
    "text",
    [
        "モデル 6 では、なぜ遅くなりますか。",
        "図 3.4 の線は何を表しますか。",
        "図3-4では",
        "表6.1によると",
        "第 2 章の例で",
        "70 ページの図",
        "このページで",
        "上の図で",
        "原則2「小さく始める」",
        "Figure 3.4 shows",
        "see Table 6.1",
        "Model 6 is slower",
        "on page 70",
        "On this page",
        "the figure above",
        "図３.４では",
        "右の図で",
        "このグラフでは",
        "次のページにある",
        "このスライドの",
        "スライド 12 では",
        "式 (3) を使うと",
        "式（３）から",
        "この章で",
        "Fig. 3 shows",
        "Equation (3) gives",
        "the chart above",
        "on the next slide",
        "参照先は図 A",
        "表Bによると",
        "Refer to the slide above",
        "the page below",
    ],
)
async def test_教材の場所や番号で指したら照合が通っても書き直す(text):
    calls = []
    writer = _writer([_draft(question=text), _FINE, _NONE], calls)
    assert await writer.write(view=_PAGE, title="天気", talks=[], language="ja") is None
    assert "pointing:" in calls[2][0][-1].parts[-1].content


@pytest.mark.parametrize(
    "text",
    [
        "モデルを 3 つ比べると",
        "モデル 3 つのうち",
        "GPT-4 と Llama 3",
        "HTTP/2 では",
        "使用率が 80% を超えると",
        "2 倍になる",
        "その式を解くと",
        "この式から",
        "手順を 2 回くり返す",
        "例を 2 つ挙げて",
        "例 2 件のうち",
        "次の段階では",
        "上の階層から",
        "次の式を解くと",
        "図を描くと",
        "表データを読むと",
        "図と API の関係",
        "three models",
        "GPT-4 is",
        "step by step",
        "the page size is 4 KB",
    ],
)
async def test_数量や製品名や式は書き直さない(text):
    writer = _writer([_draft(answer=text), _FINE], [])
    assert await writer.write(view=_PAGE, title="天気", talks=[], language="ja") == RecallQuestion(
        **{**_MADE, "answer": text}
    )


async def test_問いと答えとヒントの指す言葉を照合の指摘とまとめる():
    calls = []
    draft = _draft(question="モデル 6 と図3-4", answer="表6.1", hint="このページ")
    writer = _writer([draft, _PROBLEMS, _NONE], calls)
    assert await writer.write(view=_PAGE, title="天気", talks=[], language="ja") is None
    feedback = calls[2][0][-1].parts[-1].content
    for word in ["モデル 6", "図3-4", "表6.1", "このページ"]:
        assert (
            f'pointing: "{word}" points to a place or a number of this material. Say what it shows or what it is called.'
            in feedback
        )
    assert all(problem in feedback for problem in _PROBLEMS[1]["problems"])


_LIMIT = ModelResponse(parts=[ThinkingPart("考え中")], finish_reason="length")
_BLANK = _draft(question="　")
_NO_GOAL = _draft(to_recall="　")
_NO_REASON = ("Problems", {"problems": []})


def _sent(messages):
    return [
        [getattr(part, "content", None) or part.args for part in message.parts]
        for message in messages
    ]


@pytest.mark.parametrize(
    ("index", "broken"),
    [
        *((index, [_LIMIT]) for index in range(3)),
        (0, [_BLANK, _NO_GOAL]),
        (1, [_NO_REASON] * 2),
        (2, [_BLANK] * 2),
    ],
)
async def test_返事を得られなかった呼び出しだけを同じ内容で一度繰り返す(index, broken):
    replies = [_DRAFT, _PROBLEMS, _NONE]
    replies[index:index] = broken
    calls = []
    writer = _writer(replies, calls)
    assert await writer.write(view=_PAGE, title="天気", talks=[], language="ja") is None
    assert len(calls) == 3 + len(broken)
    (before, a), (after, b) = calls[index], calls[index + len(broken)]
    assert a.instructions == b.instructions
    assert _sent(before) == _sent(after)


@pytest.mark.parametrize("broken", [[_LIMIT] * 2, [_BLANK] * 4])
async def test_二度続けて返事を得られなければ失敗する(broken):
    calls = []
    writer = _writer(list(broken), calls)
    with pytest.raises(UnexpectedModelBehavior):
        await writer.write(view=_PAGE, title="天気", talks=[], language="ja")
    assert len(calls) == len(broken)


async def test_形の崩れた返事は理由を添えて一度だけ直させる():
    calls = []
    writer = _writer([_BLANK, _DRAFT, _FINE], calls)
    assert await writer.write(view=_PAGE, title="天気", talks=[], language="ja") == RecallQuestion(
        **_MADE
    )
    assert calls[1][0][-1].parts[-1].outcome == "retried"


@pytest.mark.parametrize("elapsed", [179, 181])
async def test_作成と照合を合わせて百八十秒で打ち切る(monkeypatch, elapsed):
    loop = asyncio.get_running_loop()
    clock = loop.time
    offset = 0
    monkeypatch.setattr(loop, "time", lambda: clock() + offset)
    replies = [_DRAFT, _FINE]

    async def respond(_messages, info):
        nonlocal offset
        kind, args = replies.pop(0)
        offset = 100 if kind == "Draft" else elapsed
        await asyncio.sleep(0.001)
        tool = next(tool for tool in info.output_tools if tool.name.endswith("_" + kind))
        return ModelResponse(parts=[ToolCallPart(tool.name, args)])

    writer = PydanticAIRecallQuestionWriter(FunctionModel(respond))
    pending = writer.write(view=_PAGE, title="天気", talks=[], language="ja")
    if elapsed < 180:
        assert await pending == RecallQuestion(**_MADE)
    else:
        with pytest.raises(TimeoutError):
            await pending
        assert not replies
