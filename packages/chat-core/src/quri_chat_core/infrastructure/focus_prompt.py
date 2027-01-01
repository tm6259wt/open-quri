"""学習者が見ている所（ページの文字、ページの画像）を、AI に渡すメッセージにする。

説明するときと、説明のあとに問いを作るときで、同じ形を使う。
"""

from dataclasses import replace
from typing import assert_never

from pydantic_ai.messages import BinaryContent

from quri_chat_core.domain.value_objects.focus_view import (
    FocusView,
    PassageView,
    RegionView,
    focus_of,
)
from quri_chat_core.domain.value_objects.message_focus import (
    MaterialPage,
    MaterialPassage,
    MaterialRegion,
    MessageFocus,
)

type Prompt = str | list[str | BinaryContent]


def _shares_page(view: FocusView, focus: MessageFocus | None) -> bool:
    if isinstance(view, PassageView) and isinstance(focus, MaterialPassage):
        return (view.passage.material_id, view.passage.page_number) == (
            focus.material_id,
            focus.page_number,
        )
    return focus_of(view) == focus


def question_prompts(
    questions: list[tuple[MessageFocus | None, str]], view: FocusView | None
) -> list[Prompt]:
    """同じページの質問が続く間は、モデルが前回の入力を再利用できる位置に本文と画像を置く。"""
    start = len(questions)
    if view:
        while start and _shares_page(view, questions[start - 1][0]):
            start -= 1

    prompts: list[Prompt] = []
    for index, (focus, words) in enumerate(questions):
        if focus is None:
            prompts.append(words)
        elif index < start:
            prompts.append(f"{describe_focus(focus)}\n\n[Student]\n{words}")
        elif index == start and view:
            if isinstance(view, PassageView) and isinstance(focus, MaterialPassage):
                view = replace(view, passage=focus)
            prompts.append(focus_prompt(view, words))
        else:
            prompts.append(
                f"[What the student is looking at]\n{describe_focus(focus, earlier=True)}"
                f"\n\n[Student]\n{words}"
            )
    return prompts


def describe_focus(focus: MessageFocus, *, earlier: bool = False) -> str:
    page = f"Page: {focus.page_number}"
    if earlier:
        page += " (its texts and picture are in the earlier message)"
    if isinstance(focus, MaterialRegion):
        return f"{page}\nThe student chose a part of this page."
    if isinstance(focus, MaterialPage):
        return f"{page}\nThe student asks about this page."
    if isinstance(focus, MaterialPassage):
        return f"{page}\nPassage: 「{focus.text}」"
    assert_never(focus)


def focus_prompt(view: FocusView, message: str) -> Prompt:
    pages = "\n".join(f"--- p.{page.page_number} ---\n{page.text}" for page in view.pages)
    context = (
        f"[What the student is looking at]\nMaterial: {view.material_title}\n"
        f"{describe_focus(focus_of(view))}\n\nTexts of the pages:\n{pages}"
    )
    student = f"[Student]\n{message}"
    if isinstance(view, RegionView):
        return [
            context,
            BinaryContent(data=view.picture.data, media_type=view.picture.media_type),
            BinaryContent(data=view.enlargement.data, media_type=view.enlargement.media_type),
            student,
        ]
    if picture := view.picture:
        return [context, BinaryContent(data=picture.data, media_type=picture.media_type), student]
    return f"{context}\n\n{student}"
