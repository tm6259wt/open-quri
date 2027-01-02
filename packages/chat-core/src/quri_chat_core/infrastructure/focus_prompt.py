"""学習者が見ている所（ページの文字、ページの画像）を、AI に渡すメッセージにする。

説明するときと、説明のあとに問いを作るときで、同じ形を使う。
"""

from typing import assert_never

from pydantic_ai.messages import BinaryContent

from quri_chat_core.domain.value_objects.focus_view import FocusView, RegionView, focus_of
from quri_chat_core.domain.value_objects.message_focus import (
    MaterialPage,
    MaterialPassage,
    MaterialRegion,
    MessageFocus,
)

type Prompt = str | list[str | BinaryContent]


def question_prompts(
    questions: list[tuple[MessageFocus | None, str]], view: FocusView | None
) -> list[Prompt]:
    """view の本文と画像を、同じ所について続けて聞いている質問のうち、最初の 1 つにだけ添える。

    続きの質問が前回の入力をそのまま含むので、モデルは読み終えた教材を読み直さずに済む。
    """
    start = len(questions)
    while view and start and questions[start - 1][0] == focus_of(view):
        start -= 1

    prompts: list[Prompt] = []
    for index, (focus, words) in enumerate(questions):
        if view and index == start:
            prompts.append(focus_prompt(view, words))
        elif focus is None:
            prompts.append(words)
        elif index < start:
            prompts.append(f"{describe_focus(focus)}\n\n[Student]\n{words}")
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
    material = material_prompt(view, view.material_title)
    student = f"[Student]\n{message}"
    if isinstance(material, str):
        return f"{material}\n\n{student}"
    return [*material, student]


def material_prompt(view: FocusView, title: str) -> Prompt:
    pages = "\n".join(f"--- p.{page.page_number} ---\n{page.text}" for page in view.pages)
    context = (
        f"[What the student is looking at]\nMaterial: {title}\n"
        f"{describe_focus(focus_of(view))}\n\nTexts of the pages:\n{pages}"
    )
    if isinstance(view, RegionView):
        return [
            context,
            BinaryContent(data=view.picture.data, media_type=view.picture.media_type),
            BinaryContent(data=view.enlargement.data, media_type=view.enlargement.media_type),
        ]
    if picture := view.picture:
        return [context, BinaryContent(data=picture.data, media_type=picture.media_type)]
    return context
